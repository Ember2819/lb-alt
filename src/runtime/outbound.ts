import { lookup } from "node:dns/promises";
import { request } from "node:https";
import ipaddr from "ipaddr.js";
import { z } from "zod";
import type { WireResponse } from "../sdk/protocol.js";
import { ensure, parse, Problem } from "./validation.js";

const outgoing = z.object({
  url: z.string().max(8192),
  headers: z.array(z.tuple([z.string().max(128), z.string().max(8192)])).max(64),
  method: z.enum(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]),
  body: z.string().max(3_000_000),
  redirect: z.enum(["follow", "error", "manual"]),
});
export function isPublic(address: string) {
  const ip = ipaddr.process(address);
  if (ip.range() !== "unicast" || ip.toString() === "168.63.129.16") return false;
  return ip.kind() === "ipv4" || (ip as ipaddr.IPv6).match(ipaddr.IPv6.parse("2000::"), 3);
}
async function one(
  url: URL,
  method: string,
  headers: Headers,
  body: Buffer,
  signal: AbortSignal,
): Promise<WireResponse> {
  ensure(
    url.protocol === "https:" && !url.port && !url.username && !url.password,
    "Use HTTPS on port 443.",
  );
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const records = await lookup(hostname, { all: true, verbatim: false });
  ensure(
    records.length && records.every((r) => isPublic(r.address)),
    "Only public addresses are reachable.",
  );
  const address = records[0];
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        signal,
        method,
        agent: false,
        headers: Object.fromEntries(headers),
        family: address.family,
        // Connect to the exact address just checked. Keep the original hostname for TLS.
        lookup: (_host, _opts, cb) => cb(null, address.address, address.family),
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > 2 * 1024 * 1024) res.destroy(new Error("Remote response too large."));
          else chunks.push(chunk);
        });
        res.on("error", reject);
        res.on("end", () => {
          resolve({
            status: res.statusCode!,
            headers: Object.entries(res.headers)
              .filter(([k]) => !["connection", "keep-alive", "transfer-encoding"].includes(k))
              .map(([k, v]) => [k, String(v)]),
            body: Buffer.concat(chunks).toString("base64"),
          });
        });
      },
    );
    req.on("error", reject);
    req.on("upgrade", (_response, socket) => {
      socket.destroy();
      reject(new Error("Unsupported protocol."));
    });
    req.end(body);
  });
}
export async function outbound(data: unknown, cancel: AbortSignal) {
  const call = parse(outgoing, data);
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(20_000)]);
  const headers = new Headers(call.headers);
  for (const key of [
    "host",
    "content-length",
    "connection",
    "upgrade",
    "expect",
    "transfer-encoding",
    "te",
    "trailer",
    "proxy-authorization",
  ])
    headers.delete(key);
  headers.set("accept-encoding", "identity");
  let url = new URL(call.url);
  let method = call.method;
  let body = Buffer.from(call.body, "base64");
  for (let i = 0; i < 5; i++) {
    const result = await one(url, method, headers, body, signal);
    const location = new Headers(result.headers).get("location");
    if (![301, 302, 303, 307, 308].includes(result.status) || !location || call.redirect === "manual")
      return result;
    ensure(call.redirect === "follow", "Unexpected redirect.");
    const next = new URL(location, url);
    // A cross-origin redirect could leak credentials in arbitrary custom headers or the body.
    ensure(next.origin === url.origin, "Follow cross-origin redirects explicitly.");
    url = next;
    if (
      (result.status === 303 && method !== "HEAD") ||
      ([301, 302].includes(result.status) && method === "POST")
    ) {
      method = "GET";
      body = Buffer.alloc(0);
      headers.delete("content-type");
    }
  }
  throw new Problem(400, "Too many redirects.");
}
