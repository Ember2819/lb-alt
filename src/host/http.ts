import type { IncomingMessage, ServerResponse } from "node:http";
import { isIP } from "node:net";
import { ensure, Problem } from "../runtime/validation.js";
import type { Mode } from "./config.js";

export const escape = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );
export function localPath(raw: string | null) {
  if (
    !raw?.startsWith("/") ||
    /^\/[/\\]/.test(raw) ||
    /[\x00-\x1f\\]/.test(raw) ||
    raw.startsWith("/_pk/")
  )
    return "/";
  const url = new URL(raw, "https://app.invalid");
  const path = url.pathname + url.search + url.hash;
  return path.startsWith("//") ? "/" : path;
}

export class Http {
  readonly host: string;
  readonly origin: string;
  readonly url: URL;
  readonly method: string;
  readonly ip: string;
  readonly cookieName: string;
  constructor(
    readonly req: IncomingMessage,
    readonly res: ServerResponse,
    readonly mode: Mode,
    private reserve?: (bytes: number) => void,
  ) {
    const authority = req.headers.host?.toLowerCase();
    ensure(
      authority && /^[a-z0-9.-]+(:[0-9]+)?$/.test(authority) && authority.length <= 260,
      "Invalid host.",
    );
    const [host, port] = authority.split(":");
    this.host = host;
    const http = mode.httpPort !== undefined;
    ensure(http ? Number(port) === mode.httpPort : !port || port === "443", "Incorrect port.", 421);
    this.origin = http ? `http://${authority}` : `https://${host}`;
    ensure(
      req.url?.startsWith("/") && !req.url.startsWith("//") && !req.url.startsWith("/\\"),
      "Invalid request path.",
    );
    this.url = new URL(req.url!, this.origin);
    ensure(this.url.origin === this.origin, "Incorrect request origin.", 421);
    this.method = req.method || "GET";
    const ip = req.headers["x-pierkit-ip"];
    this.ip = !http && typeof ip === "string" && isIP(ip) ? ip : req.socket.remoteAddress || "unknown";
    this.cookieName = http ? "pk_dev_" + port : "__Host-pierkit";
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("x-frame-options", "DENY");
    res.setHeader("referrer-policy", "no-referrer");
    res.setHeader("cross-origin-resource-policy", "same-origin");
    res.setHeader("cache-control", "private, no-store");
    res.setHeader("permissions-policy", "camera=(), microphone=(), geolocation=()");
    res.setHeader(
      "content-security-policy",
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self' https:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; worker-src 'none'",
    );
    if (!http) res.setHeader("strict-transport-security", "max-age=31536000");
  }
  get path() {
    return this.url.pathname;
  }
  get search() {
    return this.url.searchParams;
  }
  get read() {
    return ["GET", "HEAD"].includes(this.method);
  }
  get headers() {
    return this.req.headers;
  }
  get token() {
    const auth = this.headers.authorization;
    if (auth === undefined) return undefined;
    ensure(auth.startsWith("Bearer ") && auth.length <= 256, "Invalid credentials.", 401);
    return auth.slice(7);
  }
  sameOrigin() {
    const origin = this.headers.origin;
    const fetchSite = this.headers["sec-fetch-site"];
    ensure(
      (!origin || origin === this.origin) &&
        (!fetchSite || fetchSite === "none" || fetchSite === "same-origin"),
      "Cross-origin request blocked.",
      403,
    );
  }
  api() {
    this.sameOrigin();
    if (!this.read) ensure(this.headers["x-pierkit"] === "1", "Missing X-Pierkit header.", 403);
  }
  cookie(suffix = "") {
    const key = this.cookieName + suffix + "=";
    return this.headers.cookie
      ?.split(";")
      .map((x) => x.trim())
      .find((x) => x.startsWith(key))
      ?.slice(key.length);
  }
  setCookie(value: string, seconds: number, suffix = "") {
    this.res.appendHeader(
      "set-cookie",
      `${this.cookieName}${suffix}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}${this.mode.httpPort ? "" : "; Secure"}`,
    );
  }
  send(status: number, type: string, body: string | Buffer) {
    const { res } = this;
    res.statusCode = status;
    if (status !== 204 && status !== 304) {
      res.setHeader("content-type", type);
      res.setHeader("content-length", Buffer.byteLength(body));
    }
    res.end(this.method === "HEAD" || status === 204 || status === 304 ? undefined : body);
  }
  json(value: unknown, status = 200) {
    this.send(status, "application/json; charset=utf-8", JSON.stringify(value));
  }
  text(value: string, status = 200) {
    this.send(status, "text/plain; charset=utf-8", value);
  }
  html(value: string, status = 200) {
    this.send(status, "text/html; charset=utf-8", value);
  }
  redirect(url: string) {
    this.res.setHeader("location", url);
    this.text("", 303);
  }
  async bytes(max = 128 * 1024) {
    ensure(Number(this.headers["content-length"] || 0) <= max, "Request too large.", 413);
    this.reserve?.(Number(this.headers["content-length"] ?? max));
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of this.req) {
      size += chunk.length;
      ensure(size <= max, "Request too large.", 413);
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }
  async body(max?: number): Promise<unknown> {
    ensure(
      this.headers["content-type"]?.split(";")[0].trim() === "application/json",
      "Expected application/json.",
      415,
    );
    const raw = await this.bytes(max);
    try {
      return JSON.parse(raw.toString());
    } catch {
      throw new Problem(400, "Invalid JSON.");
    }
  }
  number(name: string, defaultValue: number, limit = 10000000) {
    const value = Number(this.search.get(name) ?? defaultValue);
    ensure(Number.isInteger(value) && value >= 0 && value <= limit, `Invalid ${name}.`);
    return value;
  }
  fail(e: unknown) {
    if (this.res.headersSent) {
      this.res.end();
      return;
    }
    const error =
      e instanceof Problem ? e : new Problem(500, "Internal server error.", "internal_error");
    if (!(e instanceof Problem))
      console.error(
        "Request failed",
        e instanceof Error ? e.stack?.split("\n").slice(1, 4).join("\n") : "",
      );
    if (error.status === 503) this.res.setHeader("retry-after", "1");
    this.json({ error: error.message, code: error.code }, error.status);
  }
}
