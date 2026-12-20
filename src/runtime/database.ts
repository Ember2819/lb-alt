import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { Identity, Schema, Selection, StoredFile } from "../sdk/protocol.js";
import { digest, random } from "./crypto.js";
import { readRow, selectRows, sortColumns, type StoredRow } from "./selection.js";
import { ensure, own, Problem, record, validate } from "./validation.js";

export const maxFile = 8 * 1024 * 1024;
export const maxMessage = 13 * 1024 * 1024;
const fileMeta = "key, name, type, size, owner, visibility, createdAt";
const fileUrl = (key: string) => "/_pk/files/" + key;
const CREATE = `
  CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK (id=1), schema TEXT NOT NULL, cursorKey BLOB NOT NULL);
  CREATE TABLE IF NOT EXISTS activation (id INTEGER PRIMARY KEY CHECK (id=1), version TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS records (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, collection TEXT NOT NULL,
    id TEXT NOT NULL UNIQUE, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL,
    data TEXT NOT NULL CHECK (json_valid(data))
  ) STRICT;
  CREATE INDEX IF NOT EXISTS by_creation ON records (collection, createdAt, seq);
  CREATE TABLE IF NOT EXISTS files (
    key TEXT PRIMARY KEY, owner TEXT NOT NULL, visibility TEXT NOT NULL, name TEXT NOT NULL,
    type TEXT NOT NULL, size INTEGER NOT NULL, createdAt TEXT NOT NULL, body BLOB NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS by_file_creation ON files (createdAt DESC);
`;
export function openDb(path: string) {
  const db = new DatabaseSync(path, { enableForeignKeyConstraints: true, allowExtension: false });
  try {
    db.exec(
      "PRAGMA busy_timeout=3000; PRAGMA trusted_schema=OFF; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;",
    );
    return db;
  } catch (e) {
    db.close();
    throw e;
  }
}

export class AppDatabase {
  readonly db: DatabaseSync;
  schema: Schema;
  private cursorKey: Buffer;
  constructor(path: string, limitMiB = 512) {
    this.db = openDb(path);
    try {
      const page = Number(this.db.prepare("PRAGMA page_size").get()!.page_size);
      ensure(Number.isSafeInteger(limitMiB) && limitMiB >= 1, "Invalid database size.");
      this.db.exec(`PRAGMA max_page_count=${Math.floor((limitMiB * 1024 * 1024) / page)}`);
      this.db.exec(CREATE);
      this.db.prepare("INSERT OR IGNORE INTO state VALUES(1,'{}',?)").run(randomBytes(32));
      const state = this.db.prepare("SELECT * FROM state").get()!;
      this.schema = JSON.parse(String(state.schema));
      this.cursorKey = Buffer.from(state.cursorKey as Uint8Array);
    } catch (e) {
      this.db.close();
      throw e;
    }
  }

  close() {
    this.db.close();
  }

  /** Called under the app's exclusive queue. Validate the entire change before activation. */
  migrate(next: Schema, drop: Record<string, number> = {}, version?: string) {
    if (!version && JSON.stringify(this.schema) === JSON.stringify(next) && !Object.keys(drop).length)
      return;
    const previous = this.schema;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const name of Object.keys(drop)) {
        ensure(own(previous, name) && !own(next, name), `Unexpected table deletion: ${name}.`, 409);
      }
      for (const [name, spec] of Object.entries(previous)) {
        const replacement = own(next, name);
        if (JSON.stringify(spec) === JSON.stringify(replacement)) continue;
        if (!replacement) {
          const count = Number(
            this.db.prepare("SELECT count(*) n FROM records WHERE collection=?").get(name)!.n,
          );
          ensure(
            (count === 0 && !Object.hasOwn(drop, name)) || own(drop, name) === count,
            `Removing ${name} would delete ${count} rows. Back up first and confirm with --drop-table ${name}=${count}.`,
            409,
            "table_in_use",
          );
          this.db.prepare("DELETE FROM records WHERE collection=?").run(name);
        } else if (JSON.stringify(spec.fields) !== JSON.stringify(replacement.fields)) {
          // A keyset scan makes backfills bounded and avoids modifying an active SELECT.
          let seq = 0;
          const page = this.db.prepare(
            "SELECT seq,data FROM records WHERE collection=? AND seq>? ORDER BY seq LIMIT 64",
          );
          const update = this.db.prepare("UPDATE records SET data=? WHERE seq=?");
          for (;;) {
            const rows = page.all(name, seq);
            if (!rows.length) break;
            for (const row of rows) {
              seq = Number(row.seq);
              try {
                const data = JSON.stringify(validate(replacement.fields, JSON.parse(String(row.data))));
                if (data !== row.data) update.run(data, seq);
              } catch (error) {
                if (error instanceof Problem)
                  throw new Problem(
                    409,
                    `Incompatible schema for ${name}. ${error.message} Use optional fields, defaults or a staged migration.`,
                    "schema_conflict",
                  );
                throw error;
              }
            }
          }
        }
        for (const key of Object.keys(spec.indexes))
          this.db.exec(`DROP INDEX IF EXISTS i_${digest(name + ":" + key)}`);
      }
      for (const [name, spec] of Object.entries(next)) {
        for (const key of Object.keys(spec.indexes)) {
          const columns = sortColumns(spec, key);
          this.db.exec(
            `CREATE INDEX IF NOT EXISTS i_${digest(name + ":" + key)} ON records(${columns.join(",")}) WHERE collection='${name}'`,
          );
        }
      }
      this.db.prepare("UPDATE state SET schema=?").run(JSON.stringify(next));
      if (version) this.db.prepare("INSERT OR REPLACE INTO activation VALUES(1,?)").run(version);
      this.db.exec("COMMIT");
      this.schema = next;
    } catch (error) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /** Re-check capabilities here. The worker and all its messages are untrusted. */
  run(op: string, payload: unknown, write: boolean) {
    record(payload);
    const { table, id, data, selection, options } = payload;
    ensure(typeof table === "string", "Invalid table.");
    const spec = own(this.schema, table);
    ensure(spec, "Unknown table.");
    if (["count", "collect", "paginate", "take", "first"].includes(op)) {
      return selectRows(this.db, this.cursorKey, table, spec, op, selection as Selection, options);
    }
    if (op !== "get") ensure(write, "Read-only operation.", 403);
    const now = new Date().toISOString();
    if (op === "insert") {
      const values = validate(spec.fields, data);
      const id = table + "_" + random(16);
      this.db
        .prepare("INSERT INTO records (collection,id,createdAt,updatedAt,data) VALUES (?,?,?,?,?)")
        .run(table, id, now, now, JSON.stringify(values));
      return { ...values, id, createdAt: now, updatedAt: now };
    }
    ensure(typeof id === "string", "Expected a row ID.");
    if (op === "delete")
      return (
        this.db.prepare("DELETE FROM records WHERE collection=? AND id=?").run(table, id).changes !== 0
      );
    const current = this.db
      .prepare("SELECT * FROM records WHERE collection=? AND id=?")
      .get(table, id) as StoredRow | undefined;
    if (op === "get") return current ? readRow(current) : null;
    ensure(op === "update", "Unknown database operation.");
    ensure(current, "Row not found.", 404);
    const values = validate(spec.fields, data, JSON.parse(current.data));
    this.db
      .prepare("UPDATE records SET data=?,updatedAt=? WHERE id=?")
      .run(JSON.stringify(values), now, id);
    return { ...values, id, createdAt: current.createdAt, updatedAt: now };
  }

  transfer(from: string, to: string) {
    for (const [name, spec] of Object.entries(this.schema)) {
      for (const [key, field] of Object.entries(spec.fields)) {
        if (field.kind !== "userId") continue;
        this.db
          .prepare(
            "UPDATE records SET data=json_set(data,?,?),updatedAt=? WHERE collection=? AND json_extract(data,?)=?",
          )
          .run("$." + key, to, new Date().toISOString(), name, "$." + key, from);
      }
    }
    this.db.prepare("UPDATE files SET owner=? WHERE owner=?").run(to, from);
  }
  tables() {
    const count = this.db.prepare("SELECT count(*) n FROM records WHERE collection=?");
    return Object.entries(this.schema).map(([name, spec]) => ({
      name,
      ...spec,
      count: Number(count.get(name)!.n),
    }));
  }
  stats() {
    const { n, bytes } = this.db
      .prepare("SELECT count(*) n,coalesce(sum(size),0) bytes FROM files")
      .get()!;
    return {
      rows: this.db.prepare("SELECT count(*) n FROM records").get()!.n,
      files: n,
      fileBytes: bytes,
      databaseBytes:
        Number(this.db.prepare("PRAGMA page_size").get()!.page_size) *
        Number(this.db.prepare("PRAGMA page_count").get()!.page_count),
    };
  }
  rows(table: string, offset: number, limit: number) {
    ensure(own(this.schema, table), "Unknown table.", 404);
    return this.db
      .prepare("SELECT * FROM records WHERE collection=? ORDER BY seq LIMIT ? OFFSET ?")
      .all(table, limit, offset)
      .map((r) => readRow(r as unknown as StoredRow));
  }

  putFile(name: string, body: Uint8Array, type: string, shared: boolean, owner: string): StoredFile {
    ensure(body.byteLength <= maxFile, "Files must be at most 8 MiB.", 413);
    ensure(
      typeof name === "string" &&
        name.length > 0 &&
        name.length <= 180 &&
        !/[\x00-\x1f/\\\x7f]/.test(name),
      "Invalid filename.",
    );
    ensure(/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(type) && type.length <= 128, "Invalid media type.");
    const key = random(18);
    const createdAt = new Date().toISOString();
    const visibility = shared ? "shared" : "private";
    this.db
      .prepare("INSERT INTO files VALUES(?,?,?,?,?,?,?,?)")
      .run(key, owner, visibility, name, type, body.byteLength, createdAt, body);
    return { key, owner, visibility, name, type, size: body.byteLength, createdAt, url: fileUrl(key) };
  }
  listFiles(viewer?: Identity, offset = 0) {
    const query = viewer ? "WHERE owner=? OR visibility='shared'" : "";
    return this.db
      .prepare(`SELECT ${fileMeta} FROM files ${query} ORDER BY createdAt DESC, key LIMIT 100 OFFSET ?`)
      .all(...(viewer ? [viewer.userId, offset] : [offset]))
      .map((row) => ({ ...row, url: fileUrl(String(row.key)) }));
  }
  file(key: string, viewer?: Identity, remove = false) {
    const file = this.db.prepare(`SELECT ${fileMeta} FROM files WHERE key=?`).get(key);
    if (!file || (viewer && file.owner !== viewer.userId && (remove || file.visibility !== "shared")))
      return null;
    const body = remove
      ? new Uint8Array()
      : (this.db.prepare("SELECT body FROM files WHERE key=?").get(key)!.body as Uint8Array);
    if (remove) this.db.prepare("DELETE FROM files WHERE key=?").run(key);
    return { file: { ...file, url: fileUrl(key) } as StoredFile, bytes: Buffer.from(body) };
  }
}
