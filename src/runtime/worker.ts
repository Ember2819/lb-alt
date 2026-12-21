// This file runs ONLY in the permissionless Deno subprocess. No host modules or credentials.
import type {
  Identity,
  Invocation,
  Message,
  Selection,
  WireRequest,
  WireResponse,
  WorkerMessage,
} from "../sdk/protocol.js";
import type { AppType, Auth, EndpointRequest } from "../sdk/server.js";
import * as server from "../sdk/server.js";

declare const Deno: {
  stdin: { readable: ReadableStream<BufferSource> };
  stdout: { writeSync(bytes: Uint8Array): number };
};
function send(message: WorkerMessage) {
  const bytes = new TextEncoder().encode(JSON.stringify(message) + "\n");
  for (let pos = 0; pos < bytes.length;) pos += Deno.stdout.writeSync(bytes.subarray(pos));
}
function encode(bytes: Uint8Array) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 16384)
    s += String.fromCharCode(...bytes.subarray(i, i + 16384));
  return btoa(s);
}
function decode(s: string) {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}
const pending = new Map<number, { ok: (v: unknown) => void; fail: (e: Error) => void }>();
let next = 0;

function request<T = unknown>(op: string, data: unknown): Promise<T> {
  return new Promise((ok, fail) => {
    const id = ++next;
    pending.set(id, { ok: (v) => ok(v as T), fail });
    send({ type: "call", id, op, data });
  });
}

const log =
  (level: "warn" | "error" | "info") =>
  (...parts: unknown[]) => {
    const message = parts
      .map((p) => {
        if (p instanceof Error) return p.stack || p.message;
        if (typeof p === "string") return p;
        try {
          return JSON.stringify(p);
        } catch {
          return String(p);
        }
      })
      .join(" ")
      .slice(0, 4000);
    send({ type: "log", level, message });
  };
const logger = { info: log("info"), warn: log("warn"), error: log("error") };
Object.assign(console, logger, { log: logger.info, debug: logger.info });
globalThis.fetch = async (input, init) => {
  const req = new Request(input, init);
  const result = await request<WireResponse>("fetch", {
    url: req.url,
    method: req.method,
    headers: [...req.headers],
    body: encode(new Uint8Array(await req.arrayBuffer())),
    redirect: req.redirect,
  });
  return new Response(!result.body ? null : decode(result.body), {
    status: result.status,
    headers: result.headers,
  });
};

class Range {
  filters: Selection["filters"] = [];
  eq = this.add("eq");
  gt = this.add("gt");
  lt = this.add("lt");
  gte = this.add("gte");
  lte = this.add("lte");
  private add(comparison: Selection["filters"][number][1]) {
    return (field: string, value: Selection["filters"][number][2]) => {
      if (value === undefined) throw new Error("Use null for a missing field.");
      this.filters.push([field, comparison, value]);
      return this;
    };
  }
}
function tableAPI(table: string) {
  const select = (index: string, range = new Range()) => {
    const selection: Selection = { index, filters: range.filters, order: "asc" };
    const call = (op: string) => (options?: unknown) => request(op, { table, selection, options });
    return {
      order(direction: "asc" | "desc") {
        selection.order = direction;
        return this;
      },
      first: call("first"),
      take: call("take"),
      count: call("count"),
      paginate: call("paginate"),
      collect: call("collect"),
    };
  };
  return {
    get: (id: string) => request("get", { table, id }),
    insert: (data: unknown) => request("insert", { table, data }),
    update: (id: string, data: unknown) => request("update", { table, id, data }),
    delete: (id: string) => request("delete", { table, id }),
    withIndex: (index: string, fn?: (range: Range) => Range) => select(index, fn?.(new Range())),
    where: (fields: Record<string, string | number | boolean | null> = {}) => {
      const range = new Range();
      for (const [key, value] of Object.entries(fields)) range.eq(key, value);
      return select("by_creation", range);
    },
  };
}

function auth(identity: Identity | null): Auth {
  function unauthorized(): never {
    throw Object.assign(new Error("Sign in to continue."), { public: true, status: 401 });
  }
  return {
    ...(identity ?? { userId: null, email: null, isGuest: false, isSignedIn: false }),
    requireIdentity: () => identity || unauthorized(),
    requireSignedIn: () =>
      identity?.isSignedIn ? (identity as ReturnType<Auth["requireSignedIn"]>) : unauthorized(),
  };
}
function httpRequest(req: WireRequest) {
  const url = new URL(req.url);
  const base = new Request(url, {
    method: req.method,
    headers: req.headers,
    body: req.body ? decode(req.body) : undefined,
  });
  return Object.assign(base, {
    params: req.params,
    query: url.searchParams,
    path: url.pathname,
  }) as EndpointRequest;
}

type RuntimeApp = AppType & {
  name: string;
  guestUploads?: boolean;
  requireSignIn: boolean;
  schema: Record<string, unknown>;
  auth?: { onGuestUpgrade?: Function };
  endpoints: Record<string, { handler: Function }>;
};
let app: RuntimeApp;
async function invoke(call: Invocation) {
  const ctx = {
    db: Object.fromEntries(Object.keys(app.schema).map((t) => [t, tableAPI(t)])),
    env: call.env,
    auth: auth(call.identity),
    log: logger,
    storage: {
      list: () => request("files", {}),
      put: (name: string, data: Uint8Array, options?: { type: string; shared: boolean }) =>
        request("putFile", { name, body: encode(data), ...options }),
      delete: (key: string) => request("deleteFile", { key }),
      async get(key: string) {
        const row = await request<{ file: unknown; bytes: string } | null>("file", { key });
        return row && { file: row.file, bytes: decode(row.bytes) };
      },
    },
  };
  if (call.group === "upgrade") {
    await app.auth?.onGuestUpgrade?.(ctx, { guestId: call.guestId, userId: call.identity!.userId });
    return null;
  }
  if (call.group === "endpoints") {
    const response: Response = await app.endpoints[call.name].handler(ctx, httpRequest(call.request!));
    if (!(response instanceof Response)) throw new Error("Endpoint must return a Response.");
    return {
      status: response.status,
      headers: [...response.headers],
      body: encode(new Uint8Array(await response.arrayBuffer())),
    };
  }
  return await app[call.group][call.name].handler(ctx, call.args);
}

async function perform(message: Exclude<Message, { type: "reply" }>) {
  try {
    let value: unknown;
    if (message.type === "load") {
      // Never make user code part of Deno's statically resolved module graph.
      app = Function(
        "__pierkitV1",
        '"use strict";\n' + message.code + "\nreturn __pierkit.default;",
      )({ server });
      if (!app || !app.schema)
        throw new Error("Export the default result of api.app() in server/index.ts.");
      const { name, requireSignIn, guestUploads, schema, queries, mutations, actions, endpoints } = app;
      value = { name, requireSignIn, guestUploads, schema, queries, mutations, actions, endpoints };
    } else {
      value = await invoke(message.call);
      if (pending.size) throw new Error("Unfinished database or network calls. Await every operation.");
    }
    send({ type: "result", value: value ?? null });
  } catch (err) {
    logger.error(err);
    const e = err as { public?: boolean; message?: string; status?: number };
    const allowed = e?.public || message.type === "load";
    send({
      type: "result",
      error: allowed && e?.message ? e.message.slice(0, 512) : "The server handler failed.",
      status: allowed ? (e?.status ?? 400) : 500,
    });
  }
}
let input = "";
const reader = Deno.stdin.readable.pipeThrough(new TextDecoderStream());
for await (const chunk of reader) {
  input += chunk;
  for (let end = input.indexOf("\n"); end >= 0; end = input.indexOf("\n")) {
    const message: Message = JSON.parse(input.slice(0, end));
    input = input.slice(end + 1);
    if (message.type === "reply") {
      const p = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) p?.fail(new Error(message.error));
      else p?.ok(message.value);
    } else void perform(message);
  }
}
