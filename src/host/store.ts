import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { assetName, type Archive, type Artifact } from "../runtime/artifact.js";
import { digest, random, seal, unseal } from "../runtime/crypto.js";
import { openDb } from "../runtime/database.js";
import { checkManifest, ensure } from "../runtime/validation.js";
import type { Manifest } from "../sdk/protocol.js";
import type { Policy, Settings } from "./config.js";

const CREATE = `
  CREATE TABLE IF NOT EXISTS apps (
    id TEXT PRIMARY KEY, slug TEXT UNIQUE NOT NULL, title TEXT NOT NULL, owner TEXT NOT NULL, maker TEXT,
    status TEXT NOT NULL CHECK(status IN ('active','archived','terminated')),
    policy TEXT NOT NULL, env TEXT NOT NULL, version TEXT NOT NULL,
    created INTEGER NOT NULL, updated INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS pending (slug TEXT PRIMARY KEY, payload BLOB NOT NULL);
  CREATE TABLE IF NOT EXISTS previews (
    app TEXT PRIMARY KEY REFERENCES apps(id) ON DELETE CASCADE, expires INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS releases (
    id TEXT PRIMARY KEY, app TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    manifest TEXT NOT NULL, artifact BLOB NOT NULL, bytes INTEGER NOT NULL,
    author TEXT NOT NULL, created INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS release_history ON releases (app,created DESC);
  CREATE TABLE IF NOT EXISTS sources (
    app TEXT PRIMARY KEY REFERENCES apps(id) ON DELETE CASCADE, version TEXT NOT NULL, archive BLOB NOT NULL
  );
  CREATE TABLE IF NOT EXISTS domains (
    host TEXT PRIMARY KEY, app TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    proof TEXT NOT NULL, verified INTEGER, created INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS members (
    app TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE, email TEXT NOT NULL,
    decision TEXT NOT NULL, lastSeen INTEGER, PRIMARY KEY(app,email)
  );
  CREATE TABLE IF NOT EXISTS sessions (
    hash TEXT PRIMARY KEY, scope TEXT NOT NULL, host TEXT NOT NULL, user TEXT NOT NULL,
    email TEXT, expires INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sessions_by_user ON sessions(scope,email);
  CREATE INDEX IF NOT EXISTS sessions_by_expiry ON sessions(expires);
  CREATE TABLE IF NOT EXISTS challenges (
    context TEXT PRIMARY KEY, mac TEXT NOT NULL, attempts INTEGER NOT NULL, expires INTEGER NOT NULL, attempt TEXT
  );
  CREATE TABLE IF NOT EXISTS handoffs (
    id TEXT PRIMARY KEY, data TEXT NOT NULL, expires INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS limits (
    key TEXT PRIMARY KEY, n INTEGER NOT NULL, expires INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS tokens (
    id TEXT PRIMARY KEY, hash TEXT UNIQUE NOT NULL, name TEXT NOT NULL, role TEXT NOT NULL, owner TEXT NOT NULL,
    app TEXT REFERENCES apps(id) ON DELETE CASCADE, created INTEGER NOT NULL, expires INTEGER NOT NULL, used INTEGER
  );
  CREATE TABLE IF NOT EXISTS logs (
    id INTEGER PRIMARY KEY, app TEXT NOT NULL, at INTEGER NOT NULL, level TEXT NOT NULL, message TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS by_app ON logs(app,id DESC);
  CREATE TABLE IF NOT EXISTS usage (
    app TEXT NOT NULL, day TEXT NOT NULL, requests INTEGER NOT NULL, writes INTEGER NOT NULL, failures INTEGER NOT NULL,
    PRIMARY KEY(app,day)
  );
  CREATE TABLE IF NOT EXISTS audit (
    id INTEGER PRIMARY KEY, at INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY,value TEXT NOT NULL);
  PRAGMA user_version=1;
`;
export type App = {
  id: string;
  slug: string;
  title: string;
  owner: string;
  maker: string | null;
  status: "active" | "archived" | "terminated";
  policy: Policy;
  version: string;
  created: number;
  updated: number;
  expiresAt: number | null;
};
type Row = Omit<App, "policy"> & { policy: string };
export type Release = {
  id: string;
  app: string;
  manifest: Manifest;
  artifact: Artifact;
  created: number;
  bytes: number;
  author: string;
};
export type Principal = {
  role: "admin" | "builder" | "app" | "viewer" | "tools";
  owner: string;
  app: string | null;
  id: string;
  name: string;
};
// Check expiry on every read, so an idle server or a restart cannot extend a preview.
const fromRow = (row: Row): App => ({
  ...row,
  policy: JSON.parse(row.policy),
  status:
    row.status === "active" && row.expiresAt !== null && row.expiresAt <= Date.now()
      ? "archived"
      : row.status,
});
const appColumns =
  "id,slug,title,owner,maker,status,policy,version,created,updated,(SELECT expires FROM previews WHERE app=apps.id) AS expiresAt";

export class Store {
  readonly db: DatabaseSync;
  readonly key: Buffer;
  constructor(
    readonly dir: string,
    readonly config: Settings,
  ) {
    mkdirSync(join(dir, "apps"), { recursive: true, mode: 0o700 });
    this.db = openDb(join(dir, "control.sqlite"));
    this.key = Buffer.from(config.key, "base64url");
    try {
      ensure(
        Number(this.db.prepare("PRAGMA user_version").get()!.user_version) <= 1,
        "Database is newer than this server.",
      );
      this.db.exec(CREATE);
      if (
        !this.db
          .prepare("PRAGMA table_info(challenges)")
          .all()
          .some((col) => col.name === "attempt")
      ) {
        this.db.exec("ALTER TABLE challenges ADD COLUMN attempt TEXT");
      }
      this.db.prepare("INSERT OR IGNORE INTO settings VALUES('key',?)").run(digest(this.key));
      ensure(
        this.db.prepare("SELECT value FROM settings WHERE name='key'").get()!.value === digest(this.key),
        "Master key differs from the existing installation. Restore the original host configuration.",
      );
      this.sweep();
    } catch (e) {
      this.db.close();
      throw e;
    }
  }
  sweep() {
    for (const table of ["sessions", "challenges", "handoffs", "limits", "tokens"])
      this.db.prepare(`DELETE FROM ${table} WHERE expires<=?`).run(Date.now());
    this.db
      .prepare("DELETE FROM usage WHERE day < ?")
      .run(new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10));
    this.db.exec("DELETE FROM audit WHERE id<=(SELECT max(id)-10000 FROM audit)");
    this.db
      .prepare("DELETE FROM sessions WHERE scope IN (SELECT app FROM previews WHERE expires<=?)")
      .run(Date.now());
  }
  transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw e;
    }
  }
  app(idOrSlug: string) {
    const row = this.db
      .prepare(`SELECT ${appColumns} FROM apps WHERE id=? OR slug=?`)
      .get(idOrSlug, idOrSlug) as Row | undefined;
    return row && fromRow(row);
  }
  apps() {
    return (this.db.prepare(`SELECT ${appColumns} FROM apps ORDER BY updated DESC`).all() as Row[]).map(
      fromRow,
    );
  }
  lookupHost(host: string) {
    if (host.endsWith("." + this.config.domain)) {
      const slug = host.slice(0, -this.config.domain.length - 1);
      if (slug.includes(".")) return;
      const app = this.app(slug);
      return app?.slug === slug ? app : undefined;
    }
    if (!this.config.customDomains) return;
    const row = this.db
      .prepare("SELECT app FROM domains WHERE host=? AND verified IS NOT NULL")
      .get(host);
    return row && this.app(String(row.app));
  }
  env(app: string): Record<string, string> {
    const row = this.db.prepare("SELECT env FROM apps WHERE id=?").get(app);
    return row ? unseal(this.key, "env:" + app, String(row.env)) : {};
  }
  setEnv(app: string, env: Record<string, string>) {
    this.db.prepare("UPDATE apps SET env=? WHERE id=?").run(seal(this.key, "env:" + app, env), app);
  }
  save(app: App, release: Release, env: Record<string, string>, source?: Archive) {
    const { id, slug, title, owner, maker, status, policy, version, created, updated } = app;
    this.db
      .prepare(
        `INSERT INTO apps VALUES(?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET title=excluded.title, version=excluded.version,
        policy=excluded.policy, env=excluded.env, updated=excluded.updated`,
      )
      .run(
        id,
        slug,
        title,
        owner,
        maker,
        status,
        JSON.stringify(policy),
        seal(this.key, "env:" + id, env),
        version,
        created,
        updated,
      );
    if (app.expiresAt)
      this.db.prepare("INSERT OR IGNORE INTO previews VALUES(?,?)").run(id, app.expiresAt);
    this.db
      .prepare("INSERT INTO releases VALUES(?,?,?,?,?,?,?)")
      .run(
        version,
        id,
        JSON.stringify(release.manifest),
        Buffer.from(JSON.stringify(release.artifact)),
        release.bytes,
        release.author,
        updated,
      );
    this.db
      .prepare(
        "DELETE FROM releases WHERE app=? AND id NOT IN (SELECT id FROM releases WHERE app=? ORDER BY created DESC,rowid DESC LIMIT ?)",
      )
      .run(id, id, this.config.history);
    if (source)
      this.db
        .prepare("INSERT OR REPLACE INTO sources VALUES(?,?,?)")
        .run(id, version, Buffer.from(JSON.stringify(source)));
    this.audit(release.author, "deploy", slug + "@" + version);
  }
  manifest(app: App) {
    const row = this.db
      .prepare("SELECT manifest FROM releases WHERE app=? AND id=?")
      .get(app.id, app.version);
    ensure(row, "Version not found.", 404);
    return checkManifest(JSON.parse(row.manifest as string));
  }
  // Extract only the requested bundle. A warm backend never retains the
  // frontend or base64 assets, which can account for most of a release.
  private part(app: App, path: string) {
    const row = this.db
      .prepare(
        "SELECT json_extract(CAST(artifact AS TEXT), ?) AS part FROM releases WHERE app=? AND id=?",
      )
      .get(path, app.id, app.version);
    ensure(row, "Version not found.", 404);
    return row.part as string | null;
  }
  bundle(app: App, name: "client" | "css" | "server") {
    const row = this.db
      .prepare(
        `SELECT json_extract(CAST(artifact AS TEXT), '$.format') AS format,
              json_extract(CAST(artifact AS TEXT), ?) AS code
       FROM releases WHERE app=? AND id=?`,
      )
      .get("$." + name, app.id, app.version);
    ensure(row && typeof row.code === "string", "Missing app bundle.", 500);
    ensure(row.format === 1 || row.format === 2, "Unsupported app format. Upgrade Pierkit.", 503);
    return { code: row.code, format: row.format };
  }
  asset(app: App, path: string) {
    if (!assetName.safeParse(path).success) return null;
    return this.part(app, '$.assets."' + path + '"');
  }
  release(app: App, id = app.version): Release {
    const row = this.db.prepare("SELECT * FROM releases WHERE app=? AND id=?").get(app.id, id);
    ensure(row, "Version not found.", 404);
    return {
      ...row,
      manifest: checkManifest(JSON.parse(row.manifest as string)),
      artifact: JSON.parse(Buffer.from(row.artifact as Uint8Array).toString()),
    } as Release;
  }
  history(app: string) {
    return this.db
      .prepare(
        "SELECT id,created,author,bytes FROM releases WHERE app=? ORDER BY created DESC,rowid DESC",
      )
      .all(app);
  }
  token(owner: string, role: Principal["role"], name: string, app: string | null, days: number) {
    const id = "tok_" + random(9);
    const token = "pk_" + random();
    const expires = Date.now() + days * 86400000;
    this.db
      .prepare("INSERT INTO tokens VALUES(?,?,?,?,?,?,?,?,NULL)")
      .run(id, digest(token), name, role, owner, app, Date.now(), expires);
    this.audit(owner, "token.create", id + " " + role);
    return { id, token, name, role, app, expires };
  }
  verify(token: string) {
    const row = this.db
      .prepare("SELECT id,role,name,owner,app FROM tokens WHERE hash=? AND expires>?")
      .get(digest(token), Date.now()) as Principal | undefined;
    if (!row || !this.config.admins.includes(row.owner)) return;
    this.db
      .prepare("UPDATE tokens SET used=? WHERE id=? AND (used IS NULL OR used<?)")
      .run(Date.now(), row.id, Date.now() - 60000);
    return row;
  }
  log(app: string, level: string, message: string) {
    this.db
      .prepare("INSERT INTO logs(app,at,level,message) VALUES(?,?,?,?)")
      .run(app, Date.now(), level, message.slice(0, 4000));
    this.db
      .prepare(
        "DELETE FROM logs WHERE app=? AND id <= (SELECT id FROM logs WHERE app=? ORDER BY id DESC LIMIT 1 OFFSET 250)",
      )
      .run(app, app);
  }
  logs(app: string) {
    return this.db
      .prepare("SELECT at,level,message FROM logs WHERE app=? ORDER BY id DESC LIMIT 250")
      .all(app);
  }
  audit(actor: string, action: string, target: string) {
    this.db
      .prepare("INSERT INTO audit(at,actor,action,target) VALUES(?,?,?,?)")
      .run(Date.now(), actor, action, target);
  }
  count(app: string, write = false, error = false) {
    this.db
      .prepare(
        `INSERT INTO usage VALUES(?,?,1,?,?) ON CONFLICT(app,day)
      DO UPDATE SET requests=requests+1,writes=writes+excluded.writes,failures=failures+excluded.failures`,
      )
      .run(app, new Date().toISOString().slice(0, 10), Number(write), Number(error));
  }
  limit(key: string, max: number, seconds: number) {
    const now = Date.now();
    const row = this.db
      .prepare(
        `INSERT INTO limits VALUES(?,1,?) ON CONFLICT(key)
      DO UPDATE SET n=CASE WHEN expires<=? THEN 1 ELSE n+1 END, expires=CASE WHEN expires<=? THEN excluded.expires ELSE expires END RETURNING n`,
      )
      .get(digest(key), now + seconds * 1000, now, now)!;
    ensure(Number(row.n) <= max, "Too many requests. Try again later.", 429, "rate_limited");
  }
}
