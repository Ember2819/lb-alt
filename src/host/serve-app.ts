import { extname } from "node:path";
import { ASSET_TYPES } from "../runtime/artifact.js";
import { digest } from "../runtime/crypto.js";
import { ensure, Problem, record } from "../runtime/validation.js";
import {
  matchPath,
  type Group,
  type Identity,
  type Manifest,
  type Rules,
  type WireResponse,
} from "../sdk/protocol.js";
import type { Apps } from "./apps.js";
import type { Auth } from "./auth.js";
import { browserScript, browserStyles, browserVersion } from "./browser.js";
import { files, upload } from "./files.js";
import { escape, type Http } from "./http.js";
import type { App } from "./store.js";

function toolSchema(args: Rules) {
  const properties: Record<string, object> = {};
  const required: string[] = [];
  for (const [key, spec] of Object.entries(args)) {
    const string = !["number", "boolean", "json"].includes(spec.kind);
    properties[key] = {
      type: string ? "string" : spec.integer ? "integer" : spec.kind === "json" ? undefined : spec.kind,
      enum: spec.choices,
      default: spec.fallback,
      [string ? "minLength" : "minimum"]: spec.min,
      [string ? "maxLength" : "maximum"]: spec.max,
    };
    if (!spec.optional && spec.fallback === undefined) required.push(key);
  }
  return { type: "object", properties, required, additionalProperties: false };
}
export function agentTools(manifest: Manifest) {
  return (["queries", "mutations", "actions"] as const).flatMap((group) =>
    Object.entries(manifest[group])
      .filter(([, p]) => p.tool)
      .map(([name, p]) => ({
        group,
        name,
        description: p.tool,
        inputSchema: toolSchema(p.args),
      })),
  );
}
function findRoute(manifest: Manifest, h: Http) {
  const matches = Object.entries(manifest.endpoints).flatMap(([name, route]) => {
    if (route.method !== h.method && !(h.method === "HEAD" && route.method === "GET")) return [];
    const params = matchPath(route.path, h.path);
    if (!params) return [];
    const specificity = route.path
      .split("/")
      .map((s) => (s === "*" ? "0" : s.startsWith(":") ? "1" : "2"))
      .join("");
    return [{ name, params, score: (route.method === h.method ? "1" : "0") + specificity }];
  });
  return matches.sort((a, b) => b.score.localeCompare(a.score))[0];
}
const forbiddenResponse = new Set([
  "set-cookie",
  "set-cookie2",
  "content-length",
  "transfer-encoding",
  "connection",
  "upgrade",
  "keep-alive",
  "proxy-authenticate",
  "trailer",
  "te",
  "strict-transport-security",
  "clear-site-data",
  "content-security-policy",
  "service-worker-allowed",
  "x-frame-options",
  "x-content-type-options",
  "referrer-policy",
  "x-accel-redirect",
  "x-sendfile",
  "cache-control",
  "alt-svc",
  "refresh",
]);
function respond(h: Http, value: WireResponse) {
  let type = "application/octet-stream";
  for (const [key, v] of value.headers) {
    if (forbiddenResponse.has(key)) continue;
    if (key === "content-type") type = v;
    else h.res.setHeader(key, v);
  }
  h.send(value.status, type, Buffer.from(value.body, "base64"));
}
function requestHeaders(h: Http): [string, string][] {
  const result: [string, string][] = [];
  for (const [name, values] of Object.entries(h.headers)) {
    if (
      !values ||
      /^(?:cookie|forwarded|x-forwarded-.*|x-pierkit.*|proxy-.*|x-real-ip|connection|transfer-encoding)$/.test(
        name,
      )
    )
      continue;
    for (const value of Array.isArray(values) ? values : [values]) result.push([name, value]);
  }
  return result;
}
export class Serving {
  private streams = new Set<() => void>();
  private perIp = new Map<string, number>();
  constructor(
    readonly apps: Apps,
    readonly auth: Auth,
    public localUser = "alice",
  ) {}
  private identity(h: Http, app: App) {
    if (!h.mode.local) return this.auth.session(h, app);
    const as = String(h.headers["x-pierkit-dev"] || h.search.get("as") || this.localUser);
    ensure(
      /^(guest:)?[a-zA-Z0-9_.+-]{1,48}(@[a-zA-Z0-9.-]{1,100})?$/.test(as),
      "Invalid development identity.",
    );
    if (as.startsWith("guest:"))
      return { email: null, userId: "gst_" + digest(as).slice(0, 24), isSignedIn: false, isGuest: true };
    return this.auth.account((as.includes("@") ? as : as + "@dev.test").toLowerCase());
  }
  private subscribe(h: Http, app: App, identity: Identity) {
    const count = this.perIp.get(h.ip) ?? 0;
    ensure(count < 100 && this.streams.size < 2000, "Too many live connections.", 429);
    this.perIp.set(h.ip, count + 1);
    const res = h.res;
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "x-accel-buffering": "no",
      "cache-control": "no-store, no-transform",
    });
    const notify = (kind: string, version: string) =>
      res.write("event: " + kind + "\ndata: " + version + "\n\n");
    const close = () => res.end();
    const event = (kind: string, version: string) => {
      if (res.destroyed) return;
      const fresh = h.mode.local ? this.apps.store.app(app.id) : this.apps.store.lookupHost(h.host);
      if (
        !fresh ||
        fresh.id !== app.id ||
        fresh.status !== "active" ||
        kind === "logout" ||
        this.identity(h, fresh)?.userId !== identity.userId
      ) {
        notify("logout", "logout");
        close();
        return;
      }
      if (!notify(kind, version)) close();
    };
    const timer = setInterval(() => event("ping", "keepalive"), 20000);
    this.apps.events.on(app.id, event);
    this.streams.add(close);
    res.once("close", () => {
      this.apps.events.off(app.id, event);
      clearInterval(timer);
      this.streams.delete(close);
      const remaining = (this.perIp.get(h.ip) ?? 1) - 1;
      if (remaining > 0) this.perIp.set(h.ip, remaining);
      else this.perIp.delete(h.ip);
    });
    notify("runtime", browserVersion);
    notify("version", app.version);
  }
  stop() {
    for (const close of this.streams) close();
  }
  async serve(h: Http, app: App) {
    const { path, method } = h;
    const rpc = /^\/_pk\/(queries|mutations|actions)\/([A-Za-z]\w*)$/.exec(path);
    const file = /^\/_pk\/files(?:\/([\w-]+))?$/.exec(path);
    const internal = path.startsWith("/_pk/");
    if (internal) h.api();
    if (h.headers["sec-fetch-dest"] === "serviceworker")
      throw new Problem(403, "Service workers are disabled.");
    if (!internal && !h.read && h.headers.cookie) h.sameOrigin();
    const payload = rpc && method === "POST" ? await h.body(256 * 1024) : undefined;
    const uploadBody = file && method === "POST" ? await upload(h) : undefined;
    const body = !internal && !h.read ? (await h.bytes(4 * 1024 * 1024)).toString("base64") : "";
    const store = this.apps.store;
    const check = (fresh: App, manifest: Manifest, identity: Identity | null) => {
      if (!h.mode.local && h.host !== fresh.slug + "." + store.config.domain)
        ensure(store.lookupHost(h.host)?.id === fresh.id, "App unavailable.", 404);
      if (fresh.policy.mode !== "public" || manifest.requireSignIn)
        ensure(identity?.isSignedIn, "Sign in to continue.", 401, "login_required");
    };
    const fresh = this.apps.current(app);
    const manifest = store.manifest(fresh);
    const route = internal ? null : findRoute(manifest, h);
    let identity = this.identity(h, fresh);
    if (
      !route &&
      !internal &&
      h.read &&
      (fresh.policy.mode !== "public" || manifest.requireSignIn) &&
      !identity?.isSignedIn
    )
      return h.redirect("/_pk/login?return=" + encodeURIComponent(path + h.url.search));
    check(fresh, manifest, identity);
    if (path === "/_pk/session" && h.read) {
      if (!identity) {
        ensure(h.headers["x-pierkit"] === "1", "Set X-Pierkit: 1.");
        this.apps.store.limit("guest:" + h.ip, 100, 60);
        identity = this.auth.guest(h, fresh);
      }
      return h.json({
        identity,
        dev: h.mode.local,
        tools: agentTools(manifest),
        version: fresh.version,
        styleBase: this.apps.styleBase(fresh),
        runtime: browserVersion,
      });
    }
    if (path === "/_pk/events" && method === "GET") {
      ensure(identity, "Sign in required.", 401, "login_required");
      return this.subscribe(h, fresh, identity);
    }
    if (rpc || file || route) {
      if (internal) ensure(identity, "Start a session first.", 401, "login_required");
      store.limit("app:" + fresh.id + ":" + h.ip, 600, 60);
      if (file) {
        return this.apps.withDatabase(fresh, (current, db) => {
          const identity = this.identity(h, current);
          const manifest = store.manifest(current);
          check(current, manifest, identity);
          ensure(identity, "Start a session first.", 401, "login_required");
          if (uploadBody) {
            ensure(identity.isSignedIn || manifest.guestUploads, "Guest uploads are disabled.", 403);
            store.limit("upload:" + current.id + ":" + h.ip, 30, 60);
          }
          const changed = files(h, db, file[1], uploadBody, identity);
          store.count(current.id, changed);
          if (changed) this.apps.signal(current, "change");
        });
      }
      if (rpc) {
        ensure(method === "POST", "Use POST.", 405);
      }
      return this.apps.use(fresh, async (fresh, active) => {
        const manifest = active.engine.manifest;
        const identity = this.identity(h, fresh);
        check(fresh, manifest, identity);
        if (rpc) {
          ensure(identity, "Start a session first.", 401, "login_required");
          record(payload);
          const value = await this.apps.invoke(fresh, active, {
            group: rpc[1] as Group,
            name: rpc[2],
            args: payload,
            identity,
          });
          return h.json({ value });
        }
        const route = findRoute(manifest, h);
        ensure(route, "Route not found.", 404);
        const value = await this.apps.invoke(fresh, active, {
          group: "endpoints",
          name: route.name,
          identity,
          request: {
            method,
            url: h.url.toString(),
            params: route.params,
            body,
            headers: requestHeaders(h),
          },
        });
        return respond(h, value as WireResponse);
      });
    }
    ensure(h.read, "Route not found.", 404);
    if (path === "/_pk/client.js" || path === "/_pk/style.css") {
      const runtime = h.search.get("r");
      if (h.search.get("v") !== fresh.version || (runtime && runtime !== browserVersion)) {
        // A deploy between the HTML and the deferred script would leave a
        // blank tab without the SDK to listen for further releases.
        if (path.endsWith(".js") && h.search.get("boot") === "1")
          return h.send(200, "text/javascript; charset=utf-8", "location.reload();");
        return h.text("Version changed. Refresh this page.", 409);
      }
      const js = path.endsWith(".js");
      const { format, code } = store.bundle(fresh, js ? "client" : "css");
      return js
        ? h.send(200, "text/javascript; charset=utf-8", browserScript(format, code))
        : h.send(200, "text/css; charset=utf-8", browserStyles(format, code));
    }
    ensure(!internal, "Route not found.", 404);
    const asset = store.asset(fresh, path.slice(1));
    if (asset !== null)
      return h.send(200, ASSET_TYPES[extname(path).toLowerCase()], Buffer.from(asset, "base64"));
    if (path === "/favicon.ico") return h.send(204, "image/x-icon", "");
    const icon = store.asset(fresh, "favicon.svg") ? '<link rel="icon" href="/favicon.svg">' : "";
    h.html(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(manifest.name)}</title>${icon}<link rel="stylesheet" href="/_pk/style.css?v=${fresh.version}&amp;r=${browserVersion}"><script defer src="/_pk/client.js?v=${fresh.version}&amp;r=${browserVersion}&amp;boot=1"></script></head><body style="margin:0"><div id="app"></div></body></html>`,
    );
  }
}
