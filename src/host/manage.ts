import { readFileSync } from "node:fs";
import { z } from "zod";
import { archive, MAX_DEPLOY, secretName, secrets } from "../runtime/artifact.js";
import { ensure, parse, Problem } from "../runtime/validation.js";
import { Apps, admin, owner } from "./apps.js";
import {
  provider,
  email,
  normalizePolicy,
  policySchema,
  validateAccess,
  type Policy,
} from "./config.js";
import { Monitor } from "./monitor.js";
import { Domains } from "./domains.js";
import { exportDb, files, Snapshots, upload } from "./files.js";
import type { Auth } from "./auth.js";
import { agentTools } from "./serve-app.js";
import type { Http } from "./http.js";
import type { App, Principal } from "./store.js";

const tokenRequest = z.strictObject({
  name: z.string().trim().min(1).max(70),
  role: z.enum(["builder", "app", "admin", "viewer", "tools"]),
  app: z.string().optional(),
  days: z.number().int().positive().max(365).default(90),
});
const memberRequest = z.strictObject({ email, action: z.enum(["approve", "deny", "remove", "revoke"]) });
const envRequest = z.strictObject({ set: secrets.default({}), unset: z.array(secretName).default([]) });
const access = z.strictObject({ policy: policySchema });
export class Management {
  private domains: Domains;
  private monitor = new Monitor();
  private snapshots: Snapshots;
  constructor(
    readonly apps: Apps,
    private auth: Auth,
    readonly url: (app: App) => string,
  ) {
    this.domains = new Domains(apps.store);
    this.snapshots = new Snapshots(apps.store.dir);
  }
  private get store() {
    return this.apps.store;
  }
  describe(app: App) {
    const { maker: _, ...rest } = app;
    return { ...rest, url: this.url(app) };
  }
  private policy(app: App, policy: Policy, actor: Principal) {
    const next = normalizePolicy(policy);
    if (next.mode === "public") validateAccess(next, this.store.manifest(app).requireSignIn);
    this.store.db.prepare("UPDATE apps SET policy=? WHERE id=?").run(JSON.stringify(next), app.id);
    this.store.db.prepare("DELETE FROM sessions WHERE scope=?").run(app.id);
    this.store.audit(actor.owner, "access." + next.mode, app.slug);
  }
  private summary(app: App) {
    const store = this.store;
    const usage = store.db
      .prepare(
        "SELECT day,requests,writes,failures FROM usage WHERE app=? AND day>=date('now','-29 days') ORDER BY day DESC",
      )
      .all(app.id);
    const source =
      store.db.prepare("SELECT version FROM sources WHERE app=?").get(app.id)?.version ?? null;
    return {
      ...this.describe(app),
      usage,
      source,
      env: Object.keys(store.env(app.id)).sort(),
      history: store.history(app.id),
      domains: this.domains.list(app),
    };
  }
  private async tokens(h: Http, actor: Principal, id?: string) {
    admin(actor);
    if (h.read)
      return h.json(
        this.store.db
          .prepare(
            `SELECT tokens.id,name,role,tokens.owner,app,apps.slug,tokens.created,expires,used
      FROM tokens LEFT JOIN apps ON apps.id=tokens.app ORDER BY tokens.created DESC`,
          )
          .all(),
      );
    if (h.method === "POST" && !id) {
      const input = parse(tokenRequest, await h.body());
      const app = input.app ? this.apps.get(actor, input.app) : null;
      ensure(
        !!app === (input.role === "app" || input.role === "viewer" || input.role === "tools"),
        "Specify an application for app, viewer and tools tokens only.",
      );
      ensure(!app || app.status !== "terminated", "This app is retired.", 409);
      return h.json(
        this.store.token(actor.owner, input.role, input.name, app?.id ?? null, input.days),
        201,
      );
    }
    if (h.method === "DELETE" && id) {
      ensure(
        this.store.db.prepare("DELETE FROM tokens WHERE id=?").run(id).changes,
        "Unknown token.",
        404,
      );
      this.store.audit(actor.owner, "token.revoke", id);
      return h.json({ revoked: true });
    }
    throw new Problem(405, "Unsupported token operation.");
  }
  private async appTools(h: Http, actor: Principal, ref: string) {
    ensure(
      h.token && ["tools", "builder", "admin"].includes(actor.role),
      "A tools, builder or administrator token is required.",
      403,
    );
    const authorize = () => {
      const user = this.auth.manager(h);
      ensure(user.id === actor.id, "Credential changed.", 403);
      const fresh = this.apps.current(this.apps.get(user, ref));
      ensure(this.auth.allowed(fresh, user.owner), "This account cannot sign in to the app.", 403);
      return fresh;
    };
    const app = authorize();
    if (h.read) return h.json({ version: app.version, tools: agentTools(this.store.manifest(app)) });
    ensure(h.method === "POST", "Use POST.", 405);
    const call = parse(
      z.strictObject({
        version: z.string().min(1).max(100),
        group: z.enum(["queries", "mutations", "actions"]),
        name: z.string().regex(/^[a-zA-Z]\w{0,62}$/),
        args: z.record(z.string(), z.unknown()).default({}),
      }),
      await h.body(256 * 1024),
    );
    this.store.limit("tools:" + actor.id, 600, 60);
    return this.apps.use(app, async (fresh, active) => {
      authorize();
      ensure(call.version === fresh.version, "App changed. Discover tools again.", 409);
      const handlers = active.engine.manifest[call.group];
      ensure(Object.hasOwn(handlers, call.name) && handlers[call.name].tool, "Unknown app tool.", 404);
      this.store.audit(
        actor.owner + " via " + actor.id,
        "tool." + call.group,
        fresh.slug + "." + call.name,
      );
      const value = await this.apps.invoke(fresh, active, {
        name: call.name,
        group: call.group,
        args: call.args,
        identity: this.auth.account(actor.owner),
      });
      h.json({ value });
    });
  }
  async route(h: Http, actor: Principal, path: string) {
    const store = this.store;
    const [area, ref, resource, param, extra] = path.split("/");
    const post = h.method === "POST";
    const del = h.method === "DELETE";
    ensure(!extra, "Unknown route.", 404);
    ensure(actor.role !== "viewer" || h.read || path === "logout", "Read-only token.", 403);
    if (area === "apps" && ref && resource === "tools" && !param) return this.appTools(h, actor, ref);
    if (actor.role === "tools") {
      if (path === "apps" && h.read) {
        const app = this.apps.get(actor, actor.app!);
        return h.json([
          {
            id: app.id,
            slug: app.slug,
            title: app.title,
            status: app.status,
            url: this.url(app),
            version: app.version,
          },
        ]);
      }
      if (path === "me" && h.read) return h.json({ actor, domain: store.config.domain });
      ensure(path === "logout", "Tools token cannot manage applications.", 403);
    }
    if (path === "me" && h.read) {
      return h.json({
        actor,
        domain: store.config.domain,
        emailProvider: provider(store.config),
        network: store.config.network,
        maxApps: store.config.maxApps,
        resources: actor.role === "admin" ? this.apps.resources : undefined,
        history: store.config.history,
        databaseMiB: store.config.databaseMiB,
        tls: store.config.tls,
        google: !!store.config.google,
        customDomains: store.config.customDomains,
      });
    }
    if (path === "monitor" && h.read) {
      store.limit("monitor:" + actor.id + ":" + actor.owner, 120, 60);
      return h.json(this.monitor.snapshot(this.apps, actor, h.search.get("app")));
    }
    if (area === "tokens" && !resource) return this.tokens(h, actor, ref);
    if (path === "audit" && h.read) {
      admin(actor);
      return h.json(store.db.prepare("SELECT * FROM audit ORDER BY id DESC LIMIT 200").all());
    }
    if (path === "logout" && post) {
      if (actor.id !== "session") store.db.prepare("DELETE FROM tokens WHERE id=?").run(actor.id);
      return h.json({ revoked: true });
    }
    const deploy = (input: unknown) => this.apps.deploy(actor, input, false, () => this.auth.manager(h));
    if (path === "starter" && post) {
      owner(actor);
      store.limit("deploy:" + actor.id, 40, 60);
      const { name, template, policy, expiresIn } = parse(
        z.strictObject({
          name: z.string(),
          template: z.enum(["board", "todo", "guestbook", "blank", "dashboard"]),
          policy: policySchema.optional(),
          expiresIn: z.number().int().min(1).max(168).optional(),
        }),
        await h.body(),
      );
      const starter = JSON.parse(
        readFileSync(new URL(`./starters/${template}.json`, import.meta.url), "utf8"),
      );
      ensure(!(template === "board" && policy?.mode === "public"), "Team inbox requires sign-in.");
      return h.json(this.describe(await deploy({ name, policy, expiresIn, ...starter })), 201);
    }
    if (path === "deploy" && post) {
      store.limit("deploy:" + actor.id, 40, 60);
      return h.json(this.describe(await deploy(await h.body(MAX_DEPLOY))), 201);
    }
    ensure(area === "apps", "Unknown management route.", 404);
    if (!ref && h.read) return h.json(this.apps.list(actor).map((a) => this.describe(a)));
    const app = this.apps.get(actor, ref);
    if (!resource && h.read) {
      if (app.status === "terminated") return h.json(this.summary(app));
      return this.apps.withDatabase(
        app,
        (fresh, db) =>
          h.json({
            ...this.summary(fresh),
            manifest: store.manifest(fresh),
            stats: db.stats(),
            tables: db.tables(),
          }),
        true,
      );
    }
    if (resource === "logs" && h.read) return h.json(store.logs(app.id));
    if (resource === "history" && h.read) return h.json(store.history(app.id));
    if (resource === "rollback" && post) {
      const { version } = parse(z.strictObject({ version: z.string().min(1) }), await h.body());
      const { artifact } = store.release(app, version);
      return h.json(
        this.describe(await deploy({ id: app.id, name: app.slug, expected: app.version, artifact })),
      );
    }
    if (resource === "source") {
      owner(actor);
      if (del) {
        store.db.prepare("DELETE FROM sources WHERE app=?").run(app.id);
        store.audit(actor.owner, "source.delete", app.slug);
        return h.json({ deleted: true });
      }
      ensure(h.read, "Method not allowed.", 405);
      const row = store.db.prepare("SELECT * FROM sources WHERE app=?").get(app.id);
      ensure(row, "No saved source. Deploy with --save-source.", 404);
      ensure(
        row.version === app.version || h.search.get("stale") === "1",
        "Saved source is stale. Pass --allow-stale to recover it.",
        409,
      );
      return h.json({
        app: this.describe(app),
        version: row.version,
        archive: parse(archive, JSON.parse(Buffer.from(row.archive as Uint8Array).toString())),
      });
    }
    if (resource === "lifecycle" && post) {
      const { action } = parse(
        z.strictObject({ action: z.enum(["archive", "restore", "terminate", "claim"]) }),
        await h.body(),
      );
      return h.json(this.describe(await this.apps.lifecycle(actor, app, action)));
    }
    if (resource === "env") {
      if (h.read) return h.json(Object.keys(store.env(app.id)).sort());
      ensure(post, "Method not allowed.", 405);
      const input = parse(envRequest, await h.body(160 * 1024));
      return this.apps.update(app, (fresh) => {
        const env = { ...store.env(fresh.id), ...input.set };
        for (const key of input.unset) delete env[key];
        store.setEnv(fresh.id, parse(secrets, env));
        store.audit(actor.owner, "env.update", app.slug);
        h.json(Object.keys(env).sort());
      });
    }
    if (resource === "access") {
      if (h.read) return h.json(app.policy);
      ensure(post, "Method not allowed.", 405);
      owner(actor);
      const { policy } = parse(access, await h.body());
      await this.apps.update(app, (fresh) => {
        this.auth.manager(h);
        store.transaction(() => this.policy(fresh, policy, actor));
      });
      this.apps.signal(app, "logout");
      return h.json(policy);
    }
    if (resource === "users") {
      owner(actor);
      if (h.read)
        return h.json(
          store.db
            .prepare("SELECT email,decision,lastSeen FROM members WHERE app=? ORDER BY lastSeen DESC")
            .all(app.id),
        );
      ensure(post, "Method not allowed.", 405);
      const { email: address, action } = parse(memberRequest, await h.body());
      await this.apps.update(app, (fresh) =>
        store.transaction(() => {
          this.auth.manager(h);
          if (action === "approve" || action === "remove" || action === "deny") {
            const allow = new Set(fresh.policy.allow);
            if (action === "approve") allow.add(address);
            else allow.delete(address);
            // Revoking the final named user is valid. An empty private list is closed to everyone.
            const policy = parse(policySchema, { ...fresh.policy, allow: [...allow] });
            store.db.prepare("UPDATE apps SET policy=? WHERE id=?").run(JSON.stringify(policy), app.id);
            if (action === "remove")
              store.db.prepare("DELETE FROM members WHERE app=? AND email=?").run(app.id, address);
            else
              store.db
                .prepare(
                  `INSERT INTO members VALUES(?,?,?,NULL) ON CONFLICT(app,email)
            DO UPDATE SET decision=excluded.decision`,
                )
                .run(app.id, address, action === "approve" ? "approved" : "denied");
          }
          store.db.prepare("DELETE FROM sessions WHERE scope=? AND email=?").run(app.id, address);
          store.audit(actor.owner, "user." + action, app.slug + " " + address);
        }),
      );
      this.apps.signal(app, "change");
      return h.json({ email: address, action });
    }
    if (resource === "domains") {
      if (h.read) return h.json(this.domains.list(app));
      admin(actor);
      ensure(
        param && ["POST", "PUT", "DELETE"].includes(h.method),
        "Missing hostname or invalid operation.",
      );
      const result = await this.domains.manage(app, h.method, param);
      store.audit(actor.owner, "domain." + h.method, app.slug + " " + param);
      if (del) this.apps.signal(app, "change");
      return h.json(result);
    }
    if (resource === "db" && h.read) {
      if (param === "export") {
        store.limit("export:" + actor.id, 10, 60);
        return this.snapshots.send(h, app.slug, (path) =>
          this.apps.withDatabase(app, (_, db) => exportDb(db, path), true),
        );
      }
      return this.apps.withDatabase(
        app,
        (_, db) => {
          if (param === "tables") return h.json(db.tables());
          ensure(param === "rows", "Unknown database route.", 404);
          const table = h.search.get("table");
          const limit = h.number("limit", 50, 200);
          const offset = h.number("offset", 0);
          ensure(limit > 0, "Limit must be positive.");
          if (table) return h.json({ rows: db.rows(table, offset, limit), offset, limit });
          let remaining = 200;
          const tables = db.tables().map(({ name, count }) => {
            const rows = db.rows(name, offset, Math.min(limit, remaining));
            remaining -= rows.length;
            return { name, count, rows, truncated: count > offset + rows.length };
          });
          h.json({ tables });
        },
        true,
      );
    }
    if (resource === "files") {
      const payload = post ? await upload(h) : undefined;
      return this.apps.withDatabase(
        app,
        (fresh, db) => {
          if (files(h, db, param, payload)) this.apps.signal(fresh, "change");
        },
        h.read,
      );
    }
    throw new Problem(404, "Unknown management route.");
  }
}
