import { createReadStream, mkdirSync, rmSync, readdirSync } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { backup } from "node:sqlite";
import { pipeline } from "node:stream/promises";
import type { Identity } from "../sdk/protocol.js";
import { maxFile, type AppDatabase } from "../runtime/database.js";
import { ensure } from "../runtime/validation.js";
import type { Http } from "./http.js";

export async function upload(h: Http) {
  const name = h.search.get("name") || "file";
  const type = h.headers["content-type"]?.split(";")[0] || "application/octet-stream";
  const shared = h.search.get("visibility") === "shared";
  return { name, type, shared, bytes: await h.bytes(maxFile) };
}
export function files(
  h: Http,
  db: AppDatabase,
  key: string | undefined,
  body?: Awaited<ReturnType<typeof upload>>,
  viewer?: Identity,
) {
  if (key) {
    const remove = h.method === "DELETE";
    ensure(h.read || remove, "Method not allowed.", 405);
    const value = db.file(key, viewer, remove);
    ensure(value, "File not found.", 404);
    if (remove) {
      h.json({ deleted: true });
      return true;
    }
    const { file, bytes } = value;
    const inline = ["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif"].includes(
      file.type,
    );
    h.res.setHeader("content-security-policy", "sandbox; default-src 'none'");
    h.res.setHeader(
      "content-disposition",
      `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(file.name).replaceAll("'", "%27")}`,
    );
    h.send(200, inline ? file.type : "application/octet-stream", bytes);
  } else if (h.read) h.json(db.listFiles(viewer, h.number("offset", 0)));
  else if (body) {
    const file = db.putFile(body.name, body.bytes, body.type, body.shared, viewer?.userId ?? "server");
    h.json(file, 201);
    return true;
  } else ensure(false, "Method not allowed.", 405);
  return false;
}

/** Snapshot on the data disk, outside the app DB, so exports are not limited by tmpfs. */
export class Snapshots {
  private active = 0;
  private dir: string;
  constructor(data: string) {
    this.dir = join(data, "exports");
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    for (const name of readdirSync(this.dir))
      if (/^snapshot-[a-zA-Z0-9]{6}$/.test(name)) {
        rmSync(join(this.dir, name), { force: true, recursive: true });
      }
  }
  async send(h: Http, slug: string, take: (file: string) => Promise<unknown>) {
    ensure(this.active < 2, "Another export is in progress. Try again shortly.", 503);
    this.active++;
    let dir: string | undefined;
    try {
      dir = await mkdtemp(join(this.dir, "snapshot-"));
      const file = join(dir, "data.sqlite");
      // Release the app queue before streaming to a slow client.
      await take(file);
      h.res.setHeader("content-type", "application/vnd.sqlite3");
      h.res.setHeader("content-disposition", `attachment; filename="${slug}.sqlite"`);
      h.res.setHeader("content-length", (await stat(file)).size);
      if (h.method === "HEAD") h.res.end();
      else await pipeline(createReadStream(file), h.res, { signal: AbortSignal.timeout(600000) });
    } finally {
      this.active--;
      if (dir) await rm(dir, { recursive: true, force: true });
    }
  }
}
export const exportDb = (db: AppDatabase, path: string) => backup(db.db, path, { rate: 256 });
