import { createServer, type Server } from "node:http";
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { pipeline } from "node:stream/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { MAX_DEPLOY } from "../runtime/artifact.js";
import { ensure, parse, Problem } from "../runtime/validation.js";
import { type Identity } from "../sdk/protocol.js";
import { Auth, scopeOf } from "./auth.js";
import { Apps } from "./apps.js";
import { email, type Mode, type Settings } from "./config.js";
import { Google } from "./google.js";
import { Http, escape, localPath } from "./http.js";
import { type Mailer } from "./mail.js";
import { Management } from "./manage.js";
import { Serving } from "./serve-app.js";
import { type App, type Principal, Store } from "./store.js";

const dist = fileURLToPath(new URL("../", import.meta.url));
const ui: Record<string, string> = {
  "console.js": "text/javascript; charset=utf-8",
  "login.js": "text/javascript; charset=utf-8",
  "styles.css": "text/css; charset=utf-8",
  "icon.svg": "image/svg+xml",
  "geist.woff2": "font/woff2",
  "mono.woff2": "font/woff2",
  "notices.txt": "text/plain; charset=utf-8",
};
const login = z.strictObject({ email, cli: z.boolean().default(false) });
const verify = login.extend({ code: z.string().regex(/^\d{6}$/) });
export const prefix = "/_pk/manage/";
const localPrincipal: Principal = {
  role: "admin",
  owner: "dev@example.test",
  name: "Local development",
  id: "dev",
  app: null,
};

export class Gateway {
  readonly apps: Apps;
  readonly auth: Auth;
  readonly manage: Management;
  readonly serve: Serving;
  readonly google: Google;
  readonly server: Server;
  readonly internal: Server;
  readonly store: Store;
  readonly console: string;
  localApp?: App;
  private shuttingDown = false;
  constructor(
    dir: string,
    settings: Settings,
    readonly mode: Mode = { local: false },
    mail?: Mailer,
    providerRequest?: typeof fetch,
  ) {
    this.store = new Store(dir, settings);
    this.apps = new Apps(this.store);
    this.auth = new Auth(this.store, mail, providerRequest);
    this.serve = new Serving(this.apps, this.auth);
    this.console = "console." + settings.domain;
    this.google = new Google(this.store, this.origin(this.console));
    this.manage = new Management(this.apps, this.auth, (app) =>
      this.origin(mode.local ? "127.0.0.1" : app.slug + "." + settings.domain),
    );
    // Keep a queued upload charged until dispatch finishes, including time
    // spent waiting for a worker. Unknown-length bodies reserve their maximum.
    let buffered = 0;
    this.server = createServer(
      { maxHeaderSize: 16384, headersTimeout: 15000, requestTimeout: 60_000 },
      (req, res) => {
        let h: Http;
        let reserved = 0;
        try {
          h = new Http(req, res, mode, (bytes) => {
            const limit = Math.max(
              MAX_DEPLOY + 1024 * 1024,
              Math.min(128, this.apps.resources.memoryMiB / 12) * 1024 * 1024,
            );
            ensure(buffered + bytes <= limit, "Too many uploads. Try again shortly.", 503);
            reserved += bytes;
            buffered += bytes;
          });
        } catch {
          res.writeHead(400);
          res.end("Invalid request.");
          return;
        }
        void this.dispatch(h)
          .catch((error) => h.fail(error))
          .finally(() => {
            buffered -= reserved;
          });
      },
    );
    this.internal = createServer((req, res) => {
      try {
        const url = new URL(req.url || "/", "http://internal");
        const host = url.searchParams.get("domain")?.toLowerCase() ?? "";
        if (url.pathname === "/ready" && !this.shuttingDown) {
          this.store.db.prepare("SELECT 1").get();
          res.writeHead(200);
          res.end("ready");
          return;
        }
        const known = host === this.console || this.store.lookupHost(host)?.status === "active";
        res.writeHead(url.pathname === "/allow" && known ? 200 : 403);
        res.end();
      } catch {
        res.writeHead(503);
        res.end();
      }
    });
  }
  origin(host: string) {
    return this.mode.httpPort ? `http://${host}:${this.mode.httpPort}` : "https://" + host;
  }
  private shell(h: Http, kind: "login" | "console", app?: App) {
    const title = app?.title || "Pierkit";
    const request = app?.policy.mode === "private" ? "true" : "false";
    h.res.setHeader(
      "content-security-policy",
      "default-src 'self'; img-src 'self' data:; base-uri 'none'; object-src 'none'; form-action 'self'; frame-ancestors 'none'; worker-src 'none'; style-src 'self' 'unsafe-inline'",
    );
    h.html(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${kind === "login" ? "Sign in · " : ""}${escape(title)}</title><link rel="icon" href="/_pk/ui/icon.svg"><link rel="stylesheet" href="/_pk/ui/styles.css"><script defer src="/_pk/ui/${kind}.js"></script></head><body><div id="app" data-title="${escape(title)}" data-console="${!app}" data-request="${request}" data-google="${!!this.store.config.google}" data-return="${escape(localPath(h.search.get("return")))}"></div></body></html>`,
    );
  }
  private async signIn(h: Http, app: App | undefined, identity: Identity) {
    if (!app) {
      this.auth.issue(h, identity);
      return;
    }
    const guest = this.auth.session(h, app);
    if (!guest?.isGuest) {
      return this.apps.update(app, (fresh) => {
        ensure(
          fresh.status === "active" && identity.email && this.auth.allowed(fresh, identity.email),
          "Access denied.",
          403,
        );
        this.auth.issue(h, identity, fresh);
        this.apps.signal(fresh, "change");
      });
    }
    await this.apps.use(app, async (fresh, active) => {
      ensure(identity.email && this.auth.allowed(fresh, identity.email), "Access denied.", 403);
      if (this.auth.session(h, fresh)?.userId === guest.userId) {
        await this.apps.invoke(fresh, active, {
          group: "upgrade",
          name: "",
          guestId: guest.userId,
          identity,
        });
      }
      this.auth.issue(h, identity, fresh);
      this.apps.signal(fresh, "change");
    });
  }
  private async dispatch(h: Http) {
    ensure(!this.shuttingDown, "Service is restarting.", 503);
    const { path, method } = h;
    const local = this.mode.local;
    if (local) {
      ensure(
        ["127.0.0.1", "localhost"].includes(h.host) &&
          !h.headers.forwarded &&
          !h.headers["x-forwarded-for"] &&
          !h.headers["x-forwarded-host"],
        "Use the loopback dev address.",
        403,
      );
    }
    const control = !local && h.host === this.console;
    const app = local ? this.localApp : control ? undefined : this.store.lookupHost(h.host);
    ensure(control || app?.status === "active", "This app is not available.", 404);
    if (path.startsWith(prefix) && (control || local)) {
      const actor = this.auth.manager(h);
      return this.manage.route(h, actor, path.slice(prefix.length));
    }
    if (control && h.read && path === "/pierkit.tgz") {
      const file = join(dist, "install/pierkit.tgz");
      ensure(existsSync(file), "Run npm run package on the server.", 404);
      h.res.setHeader("content-type", "application/gzip");
      h.res.setHeader("content-length", statSync(file).size);
      h.res.setHeader("cache-control", "public, max-age=60");
      return pipeline(createReadStream(file), h.res);
    }
    if (control && h.read && path === "/sdk.md")
      return h.text(readFileSync(join(dist, "../docs/sdk.md"), "utf8"));
    if (control && h.read && (path === "/agents.md" || path === "/llms.txt")) {
      const text = readFileSync(join(dist, "../templates/AGENTS.md"), "utf8");
      return h.text(
        "Install with npm install --global --ignore-scripts " +
          h.origin +
          "/pierkit.tgz\nSet PIERKIT_URL=" +
          h.origin +
          " and PIERKIT_TOKEN from your operator.\nSDK guide at " +
          h.origin +
          "/sdk.md\n\n" +
          text,
      );
    }
    if (h.read && path.startsWith("/_pk/ui/") && (!local || path === "/_pk/ui/geist.woff2")) {
      const name = path.slice(8);
      ensure(Object.hasOwn(ui, name), "Unknown asset.", 404);
      h.res.setHeader("cache-control", "public, max-age=300");
      return h.send(200, ui[name], readFileSync(join(dist, "ui", name)));
    }
    if (!local && path === "/_pk/login" && h.read) return this.shell(h, "login", app);
    if (!local && path === "/_pk/google" && h.read) return this.google.start(h, scopeOf(app));
    if (control && path === "/_pk/google/callback" && h.read) return this.google.callbackFor(h);
    if (!local && path === "/_pk/google/finish" && h.read) {
      const flow = this.google.finish(h, scopeOf(app));
      ensure(this.auth.allowed(app, flow.address), "Access denied.", 403);
      await this.signIn(h, app, this.auth.account(flow.address));
      return h.redirect(flow.returnTo);
    }
    if (!local && path === "/_pk/code" && method === "POST") {
      h.api();
      const body = parse(login, await h.body(4096));
      this.auth.send(h, app, body.email, body.cli);
      return h.json({ sent: true });
    }
    if (!local && path === "/_pk/request" && method === "POST") {
      h.api();
      ensure(app?.policy.mode === "private", "Access requests unavailable.", 404);
      const body = parse(login, await h.body(4096));
      this.store.limit("request:" + h.ip, 10, 900);
      if (!this.auth.allowed(app, body.email))
        this.store.db
          .prepare(
            `INSERT INTO members VALUES(?,?,'pending',NULL)
        ON CONFLICT(app,email) DO UPDATE SET decision='pending' WHERE decision!='denied'`,
          )
          .run(app.id, body.email);
      return h.json({ requested: true });
    }
    if (!local && path === "/_pk/verify" && method === "POST") {
      h.api();
      const body = parse(verify, await h.body(4096));
      const identity = await this.auth.verify(h, app, body.email, body.code, body.cli);
      if (body.cli && control)
        return h.json(this.store.token(body.email, "admin", "CLI login", null, 30));
      await this.signIn(h, app, identity);
      return h.json({ identity });
    }
    if (path === "/_pk/logout" && method === "POST") {
      h.api();
      this.auth.revoke(h);
      h.setCookie("", 0);
      h.res.setHeader("clear-site-data", '"cache", "storage"');
      if (app) this.apps.signal(app, "change");
      return h.json({ ok: true });
    }
    if (control) {
      ensure(h.read && !path.startsWith("/_pk"), "Unknown route.", 404);
      if (!this.auth.session(h))
        return h.redirect("/_pk/login?return=" + encodeURIComponent(path + h.url.search));
      return this.shell(h, "console");
    }
    return this.serve.serve(h, app!);
  }
  async deployLocal(name: string, artifact: unknown, env: Record<string, string>) {
    ensure(this.mode.local, "Development only.");
    const existing = this.store.app(name);
    this.localApp = await this.apps.deploy(localPrincipal, { name, id: existing?.id, artifact }, true);
    this.store.setEnv(this.localApp.id, env);
    return this.localApp;
  }
  async close() {
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    this.serve.stop();
    const stop = (s: Server) =>
      s.listening ? new Promise<void>((resolve) => s.close(() => resolve())) : Promise.resolve();
    await Promise.all([stop(this.server), stop(this.internal)]);
    await this.apps.shutdown();
    await Promise.allSettled(this.auth.deliveries);
    this.store.db.close();
  }
}

export function listen(server: Server, port: number, host = "127.0.0.1") {
  return new Promise<number>((resolve, reject) => {
    const fail = (e: Error) => reject(e);
    server.once("error", fail);
    server.listen(port, host, () => {
      server.off("error", fail);
      const addr = server.address();
      if (!addr || typeof addr === "string") reject(new Problem(500, "No TCP address."));
      else resolve(addr.port);
    });
  });
}
