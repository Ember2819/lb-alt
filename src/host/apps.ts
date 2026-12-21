import { join } from "node:path";
import { EventEmitter } from "node:events";
import { z } from "zod";
import { archive, checkArtifact, secrets, type Archive } from "../runtime/artifact.js";
import { digest, random, seal, unseal } from "../runtime/crypto.js";
import { AppDatabase } from "../runtime/database.js";
import { Engine, prepare, Queue } from "../runtime/engine.js";
import { ensure, parse, Problem } from "../runtime/validation.js";
import type { Invocation } from "../sdk/protocol.js";
import { normalizePolicy, policySchema, slug, validateAccess } from "./config.js";
import { RuntimePool } from "./resources.js";
import type { App, Principal, Release, Store } from "./store.js";

const deployment = z.strictObject({
  name: slug,
  id: z.string().optional(),
  artifact: z.unknown(),
  policy: policySchema.optional(),
  source: archive.optional(),
  env: secrets.optional(),
  expiresIn: z.number().int().min(1).max(168).optional(),
  drop: z.record(z.string().regex(/^[a-zA-Z]\w{0,62}$/), z.number().int().nonnegative()).optional(),
  expected: z.string().optional(),
});
type Pending = { app: App; release: Release; env: string; source?: Archive };
type Active = { engine: Engine };

function fingerprints({ artifact, manifest }: Release) {
  const code = [
    artifact.format,
    digest(artifact.client),
    digest(artifact.server),
    digest(JSON.stringify(artifact.assets)),
    digest(JSON.stringify(manifest)),
  ].join(".");
  return { code, css: digest(artifact.css) };
}

export function manages(actor: Principal, app: App) {
  return (
    actor.role === "admin" || (actor.role === "builder" ? app.maker === actor.id : actor.app === app.id)
  );
}
export function admin(actor: Principal) {
  ensure(actor.role === "admin", "Administrator token required.", 403);
}
export function owner(actor: Principal) {
  ensure(
    actor.role === "admin" || actor.role === "builder",
    "This action needs an owner or builder token.",
    403,
  );
}

export class Apps {
  readonly events = new EventEmitter();
  private styles = new Map<string, { code: string; css: string; base: string }>();
  private queues = new Map<string, Queue>();
  private pool: RuntimePool<Engine>;
  private reserved = 0;
  private stopped = false;
  private timer: NodeJS.Timeout;
  constructor(readonly store: Store) {
    this.events.setMaxListeners(0);
    this.recover();
    this.pool = new RuntimePool(store.config);
    this.timer = setInterval(() => store.sweep(), 60_000).unref();
  }
  workers() {
    return this.pool.workers();
  }
  get resources() {
    return this.pool.status;
  }

  private database(app: App) {
    return new AppDatabase(
      join(this.store.dir, "apps", app.id + ".sqlite"),
      this.store.config.databaseMiB,
    );
  }
  private activate({ app, release, env, source }: Pending) {
    this.store.transaction(() => {
      const previous = this.store.app(app.id);
      this.store.save(app, release, unseal(this.store.key, "pending:" + app.id, env), source);
      this.store.db.prepare("DELETE FROM pending WHERE slug=?").run(app.slug);
      if (previous && JSON.stringify(previous.policy) !== JSON.stringify(app.policy)) {
        this.store.db.prepare("DELETE FROM sessions WHERE scope=?").run(app.id);
        this.store.audit(release.author, "access." + app.policy.mode, app.slug);
      } else if (app.policy.mode !== "public" || release.manifest.requireSignIn) {
        this.store.db.prepare("DELETE FROM sessions WHERE scope=? AND email IS NULL").run(app.id);
      }
    });
  }
  // The control DB and each app DB are independent WAL databases. An interrupted
  // publish can be completed iff the app's schema and activation marker committed.
  private recover() {
    for (const row of this.store.db.prepare("SELECT slug,payload FROM pending").iterate()) {
      const entry: Pending = JSON.parse(Buffer.from(row.payload as Uint8Array).toString());
      const db = this.database(entry.app);
      try {
        const marker = db.db.prepare("SELECT version FROM activation").get();
        if (marker?.version === entry.app.version) this.activate(entry);
        else this.store.db.prepare("DELETE FROM pending WHERE slug=?").run(entry.app.slug);
      } finally {
        db.close();
      }
    }
  }
  private async serial<T>(slug: string, fn: () => T | Promise<T>): Promise<T> {
    ensure(!this.stopped, "Server is shutting down.", 503);
    const queue = this.queues.get(slug) ?? new Queue();
    this.queues.set(slug, queue);
    try {
      return await queue.run(fn);
    } finally {
      if (!queue.size) this.queues.delete(slug);
    }
  }
  private logging(app: string) {
    return (level: "info" | "warn" | "error", message: string) => this.store.log(app, level, message);
  }
  private liveDatabase(app: App) {
    const db = this.database(app);
    if (db.db.prepare("SELECT version FROM activation").get()?.version !== app.version) {
      db.close();
      throw new Problem(503, "Deployment recovery required. Check disk space and restart the host.");
    }
    return db;
  }
  private required(id: string) {
    const app = this.store.app(id);
    ensure(app, "App not found.", 404);
    return app;
  }
  get(actor: Principal, id: string) {
    const app = this.required(id);
    ensure(manages(actor, app), "App not found.", 404);
    return app;
  }
  list(actor: Principal) {
    return this.store.apps().filter((a) => manages(actor, a));
  }
  // A run of stylesheet-only releases can share a mounted client. Keep just
  // fingerprints in memory. An unknown release always falls back to a reload.
  styleBase(app: App) {
    return this.styles.get(app.id)?.base ?? app.version;
  }
  async deploy(actor: Principal, raw: unknown, local = false, reauthorize?: () => void) {
    ensure(actor.role !== "viewer" && actor.role !== "tools", "Token cannot deploy.", 403);
    const input = parse(deployment, raw);
    const artifact = checkArtifact(input.artifact);
    return this.serial(input.name, () =>
      this.pool.run(input.name, async (slot, heapMiB) => {
        reauthorize?.();
        const existing = this.store.app(input.name);
        if (existing) {
          ensure(
            input.id === existing.id && manages(actor, existing),
            "This app name is taken. Use its bound project or choose a new name.",
            409,
          );
          ensure(existing.status === "active", "Restore the app before deploying.", 409);
          ensure(input.expiresIn === undefined, "Only new apps can have an expiry.", 409);
          if (input.expected)
            ensure(
              input.expected === existing.version,
              "Another version is live. Inspect and try again.",
              409,
            );
        } else {
          ensure(!input.id, "This project's binding does not exist on this host.", 404);
          owner(actor);
          ensure(
            this.store.apps().length + this.reserved < this.store.config.maxApps,
            "App limit reached.",
            409,
          );
        }
        if (input.policy || input.source || Object.keys(input.drop ?? {}).length) owner(actor);
        const id = existing?.id ?? "app_" + random(15);
        let policy: App["policy"] = input.policy
          ? normalizePolicy(input.policy)
          : (existing?.policy ?? { mode: "private", allow: [actor.owner] });
        const previous = this.store.env(id);
        const env = parse(secrets, local ? (input.env ?? {}) : { ...previous, ...input.env });
        ensure(this.reserved < 3, "Too many concurrent deploys.", 503);
        this.reserved++;
        let candidate: AppDatabase | undefined;
        try {
          const log = this.logging(id);
          slot.value?.close();
          slot.value = undefined;
          const { worker, manifest } = await prepare(artifact.server, log, heapMiB);
          // Preflight workers use an empty environment. Never carry them into the live runtime.
          worker.close();
          reauthorize?.();
          if (local) policy = { mode: manifest.requireSignIn ? "signed" : "public", allow: [] };
          validateAccess(policy, manifest.requireSignIn);
          const now = Date.now();
          const app: App = {
            id,
            slug: input.name,
            title: manifest.name,
            owner: existing?.owner ?? actor.owner,
            maker: existing ? existing.maker : actor.role === "builder" ? actor.id : null,
            status: "active",
            policy,
            version: "v_" + random(10),
            created: existing?.created ?? now,
            updated: now,
            expiresAt: existing?.expiresAt ?? (input.expiresIn ? now + input.expiresIn * 3600000 : null),
          };
          const release: Release = {
            id: app.version,
            app: id,
            manifest,
            artifact,
            created: now,
            author: actor.owner + " via " + actor.name,
            bytes: Buffer.byteLength(JSON.stringify(artifact)),
          };
          // After a host restart, compare the prior bundle only on the first
          // edit of an open app. Never scan or rebuild the fleet at startup.
          let last = this.styles.get(id);
          if (!last && existing && this.events.listenerCount(id))
            last = { ...fingerprints(this.store.release(existing)), base: existing.version };
          const { code, css } = fingerprints(release);
          const base =
            last?.code === code &&
            last.css !== css &&
            JSON.stringify(previous) === JSON.stringify(env) &&
            JSON.stringify(existing?.policy) === JSON.stringify(policy)
              ? last.base
              : app.version;
          candidate = this.database(app);
          const pending: Pending = {
            app,
            release,
            env: seal(this.store.key, "pending:" + id, env),
            source: input.source,
          };
          this.store.db
            .prepare("INSERT INTO pending VALUES(?,?)")
            .run(app.slug, Buffer.from(JSON.stringify(pending)));
          try {
            candidate.migrate(manifest.schema, input.drop, app.version);
          } catch (error) {
            this.store.db.prepare("DELETE FROM pending WHERE slug=?").run(app.slug);
            throw error;
          }
          this.activate(pending);
          this.styles.set(id, { code, css, base });
          this.signal(app, "version");
          return app;
        } finally {
          candidate?.close();
          this.reserved--;
        }
      }),
    );
  }

  current(app: App, allowArchived = false) {
    const fresh = this.required(app.id);
    ensure(
      fresh.status === "active" || (allowArchived && fresh.status === "archived"),
      "App unavailable.",
      410,
    );
    ensure(
      !this.store.db.prepare("SELECT 1 FROM pending WHERE slug=?").get(app.slug),
      "Deployment recovery required. Check disk space and restart the host.",
      503,
    );
    return fresh;
  }
  /** Re-check the app after both queues. Only handler calls need a worker. */
  async use<T>(app: App, fn: (fresh: App, active: Active) => T | Promise<T>): Promise<T> {
    return this.serial(app.slug, () =>
      this.pool.run(app.slug, async (slot, heapMiB) => {
        const fresh = this.current(app);
        if (!slot.value) {
          const { code } = this.store.bundle(fresh, "server");
          const manifest = this.store.manifest(fresh);
          slot.value = new Engine(
            this.liveDatabase(fresh),
            code,
            manifest,
            this.logging(fresh.id),
            this.store.config.network,
            heapMiB,
          );
        }
        try {
          return await fn(fresh, { engine: slot.value });
        } finally {
          if (!slot.value.running) {
            slot.value.close();
            slot.value = undefined;
          }
        }
      }),
    );
  }
  async withDatabase<T>(
    app: App,
    fn: (fresh: App, db: AppDatabase) => T | Promise<T>,
    allowArchived = false,
  ) {
    return this.serial(app.slug, async () => {
      const fresh = this.current(app, allowArchived);
      const db = this.liveDatabase(fresh);
      try {
        return await fn(fresh, db);
      } finally {
        db.close();
      }
    });
  }
  async update<T>(app: App, fn: (fresh: App) => T) {
    return this.serial(app.slug, () => fn(this.required(app.id)));
  }
  signal(app: App, kind: "version" | "change" | "logout") {
    this.events.emit(app.id, kind, app.version);
  }
  async invoke(app: App, active: Active, call: Omit<Invocation, "env">) {
    try {
      const { value, changed } = await active.engine.invoke({ ...call, env: this.store.env(app.id) });
      this.store.count(app.id, changed);
      if (changed) this.signal(app, "change");
      return value;
    } catch (e) {
      this.store.count(app.id, false, true);
      if (e instanceof Problem && e.status >= 500)
        this.store.log(app.id, "error", `${call.group}.${call.name}: ${e.message}`);
      throw e;
    }
  }
  async lifecycle(actor: Principal, app: App, action: "archive" | "restore" | "terminate" | "claim") {
    owner(actor);
    if (action === "terminate") admin(actor);
    return this.update(app, (fresh) => {
      const expired = !!fresh.expiresAt && fresh.expiresAt <= Date.now();
      const status =
        action === "archive" ? "archived" : action === "terminate" ? "terminated" : "active";
      ensure(fresh.status !== "terminated", "This app is retired.", 409);
      if (action === "claim") {
        ensure(fresh.expiresAt, "This app is already permanent.", 409);
        ensure(
          fresh.status === "active" || expired,
          "Restore the archived preview before claiming it.",
          409,
        );
      } else ensure(status !== fresh.status, "Invalid lifecycle transition.", 409);
      this.pool.evict(fresh.slug);
      this.store.transaction(() => {
        this.store.db
          .prepare("UPDATE apps SET status=?,updated=? WHERE id=?")
          .run(status, Date.now(), app.id);
        if (action === "claim" || action === "terminate" || (action === "restore" && expired)) {
          this.store.db.prepare("DELETE FROM previews WHERE app=?").run(app.id);
        }
        if (action !== "claim" || expired)
          this.store.db.prepare("DELETE FROM sessions WHERE scope=?").run(app.id);
        if (status === "terminated") {
          this.store.db.prepare("DELETE FROM tokens WHERE app=?").run(app.id);
          this.store.db.prepare("DELETE FROM domains WHERE app=?").run(app.id);
        }
        this.store.audit(actor.owner, action, app.slug);
      });
      if (action !== "claim" || expired) this.signal(fresh, "logout");
      return this.required(app.id);
    });
  }
  async shutdown() {
    this.stopped = true;
    clearInterval(this.timer);
    await Promise.all([...this.queues.values()].map((q) => q.drain()));
    this.pool.close();
  }
}
