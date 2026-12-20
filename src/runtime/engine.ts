import { z } from "zod";
import type { Invocation, Manifest, WireResponse } from "../sdk/protocol.js";
import { AppDatabase, maxFile } from "./database.js";
import { outbound } from "./outbound.js";
import { Sandbox, type Logger } from "./sandbox.js";
import { checkManifest, ensure, own, parse, Problem, record, validate } from "./validation.js";

const response = z.strictObject({
  status: z.number().int().min(200).max(599),
  headers: z
    .array(
      z.tuple([
        z
          .string()
          .max(128)
          .regex(/^[a-z0-9-]+$/),
        z
          .string()
          .max(8192)
          .regex(/^[\x20-\x7e\x80-\xff]*$/),
      ]),
    )
    .max(64),
  body: z
    .string()
    .max(12 * 1024 * 1024)
    .regex(/^[\w+/=]*$/),
});

export class Queue {
  private tail: Promise<unknown> = Promise.resolve();
  size = 0;
  async run<T>(fn: () => T | Promise<T>): Promise<T> {
    ensure(this.size < 64, "App is busy. Try again shortly.", 503);
    this.size++;
    const result = this.tail.then(fn);
    this.tail = result.catch(() => undefined);
    try {
      return await result;
    } finally {
      this.size--;
    }
  }
  async drain() {
    await this.tail;
  }
}

export async function prepare(code: string, log: Logger, heapMiB = 96) {
  const worker = new Sandbox(log, heapMiB);
  try {
    const manifest = checkManifest(await worker.execute({ type: "load", code }, 5000));
    return { worker, manifest };
  } catch (error) {
    worker.close();
    throw error;
  }
}

/** One warm process and one serialized SQLite writer per active app. */
export class Engine {
  private worker?: Sandbox;
  private activeSecrets: string[] = [];
  readonly log: Logger;
  constructor(
    readonly db: AppDatabase,
    public code: string,
    public manifest: Manifest,
    logger: Logger,
    readonly network = true,
    private heapMiB = 96,
  ) {
    this.log = (level, message) => {
      for (const value of this.activeSecrets)
        if (value.length) message = message.replaceAll(value, "[redacted]").slice(0, 4000);
      logger(level, message);
    };
  }

  get processInfo() {
    const pid = this.worker?.pid;
    return pid && this.worker ? { pid, started: this.worker.started } : undefined;
  }
  get running() {
    return !!this.worker && !this.worker.closed;
  }
  stop() {
    this.worker?.close();
    this.worker = undefined;
  }
  close() {
    this.stop();
    this.db.close();
  }

  async invoke(call: Invocation, timeout?: number): Promise<{ value: unknown; changed: boolean }> {
    const { group, name, identity } = call;
    let write = group === "mutations" || group === "upgrade";
    if (group === "endpoints") {
      const endpoint = own(this.manifest.endpoints, name);
      ensure(endpoint && call.request, "Unknown endpoint.", 404);
      write = !endpoint.readOnly;
    } else if (group === "upgrade") {
      ensure(call.guestId && identity?.isSignedIn, "Cannot transfer this session.", 403);
    } else {
      const op = own(this.manifest[group], name);
      ensure(op, "Unknown handler.", 404);
      call.args = validate(op.args, call.args ?? {});
    }
    if (this.manifest.requireSignIn) ensure(identity?.isSignedIn, "Sign in to continue.", 401);
    if (!this.worker || this.worker.closed) {
      const { worker, manifest } = await prepare(this.code, this.log, this.heapMiB);
      if (JSON.stringify(manifest) !== JSON.stringify(this.manifest)) {
        worker.close();
        throw new Problem(
          500,
          "Backend configuration changed on restart. Keep the schema deterministic.",
        );
      }
      this.worker = worker;
    }
    const db = this.db;
    const changes = () => db.db.prepare("SELECT total_changes() n").get()!.n;
    const before = changes();
    let requests = 0;
    let transferred = 0;
    const bridge = (op: string, data: unknown, signal: AbortSignal) => {
      ensure(db.db.isTransaction, "Database transaction aborted.", 507);
      if (op === "fetch") {
        ensure(this.network && ++requests <= 10, "Outbound network unavailable.");
        return outbound(data, signal);
      }
      if (op === "files") return db.listFiles();
      if (op === "putFile") {
        record(data);
        ensure(
          write && typeof data.body === "string" && typeof data.name === "string",
          "Missing file or write permission.",
        );
        return db.putFile(
          data.name,
          Buffer.from(data.body, "base64"),
          String(data.type || "application/octet-stream"),
          data.shared === true,
          identity?.userId ?? "server",
        );
      }
      if (op === "file" || op === "deleteFile") {
        record(data);
        ensure(typeof data.key === "string" && (op === "file" || write), "Invalid file operation.");
        const file = db.file(data.key, undefined, op === "deleteFile");
        if (op === "deleteFile") return !!file;
        if (!file) return null;
        transferred += file.bytes.length;
        ensure(transferred <= maxFile * 2, "Too many bytes read.");
        return { ...file, bytes: file.bytes.toString("base64") };
      }
      const value = db.run(op, data, write);
      transferred += JSON.stringify(value).length;
      ensure(transferred <= maxFile * 2, "Too many bytes read.");
      return value;
    };
    this.activeSecrets = Object.values(call.env);
    try {
      db.db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
      const raw = await this.worker.execute(
        { type: "run", call },
        timeout ?? (group === "actions" || group === "endpoints" ? 30_000 : 10_000),
        bridge,
      );
      let value = raw;
      if (group === "endpoints") {
        const res: WireResponse = parse(response, raw);
        value = res;
        if (res.status >= 400) {
          db.db.exec("ROLLBACK");
          return { value, changed: false };
        }
      } else
        ensure(
          Buffer.byteLength(JSON.stringify(raw) ?? "") <= 2 * 1024 * 1024,
          "Handler result exceeds 2 MiB.",
          413,
        );
      if (group === "upgrade") db.transfer(call.guestId!, identity!.userId);
      ensure(db.db.isTransaction, "Database transaction aborted.", 507);
      db.db.exec("COMMIT");
      return { value, changed: write && changes() !== before };
    } catch (e) {
      if (db.db.isTransaction) db.db.exec("ROLLBACK");
      if (!(e instanceof Problem) || e.status >= 500) this.stop();
      throw e;
    } finally {
      this.activeSecrets = [];
    }
  }
}
