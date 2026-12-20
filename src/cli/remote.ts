import { createWriteStream, existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { random } from "../runtime/crypto.js";
import { ensure, Problem } from "../runtime/validation.js";
import type { App, Principal } from "../host/store.js";
import { atomic, project } from "./compiler.js";

const management = "/_pk/manage/";
export type HostedApp = App & { url: string };
export type Profile = { url: string; token: string };
export type Who = { actor: Principal; domain: string };
const profilePath = join(
  process.env.PIERKIT_HOME || join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "pierkit"),
  "credentials.json",
);
export function origin(input: string) {
  const parsed = new URL(input);
  ensure(
    parsed.protocol === "https:" ||
      (parsed.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname)),
    "Use an HTTPS console address.",
  );
  ensure(
    !parsed.username && !parsed.password && parsed.pathname === "/" && !parsed.search && !parsed.hash,
    "Use the console origin without a path or credentials.",
  );
  return parsed.origin;
}
export function profile(local = false): Profile {
  if (local) {
    const file = join(process.cwd(), ".pierkit/dev.json");
    ensure(existsSync(file), "Run pierkit dev in this app first.");
    const config = JSON.parse(readFileSync(file, "utf8"));
    ensure(new URL(origin(config.url)).hostname === "127.0.0.1", "Invalid local dev endpoint.");
    return config;
  }
  const { PIERKIT_URL: url, PIERKIT_TOKEN: token } = process.env;
  if (token) {
    ensure(url, "Set PIERKIT_URL to the console origin for this token.");
    return { url: origin(url), token };
  }
  ensure(
    existsSync(profilePath),
    "Run pierkit login https://console.example.com or set PIERKIT_URL and PIERKIT_TOKEN.",
  );
  const saved = JSON.parse(readFileSync(profilePath, "utf8"));
  const endpoint = origin(saved.url);
  ensure(
    !url || origin(url) === endpoint,
    "PIERKIT_URL does not match the saved credentials. Log in to this host first.",
  );
  return { url: endpoint, token: saved.token };
}
export function saveProfile(value: Profile) {
  atomic(profilePath, JSON.stringify(value) + "\n");
}
export function clearProfile() {
  if (!process.env.PIERKIT_TOKEN) rmSync(profilePath, { force: true });
}

export class Remote {
  constructor(readonly config: Profile) {}
  get url() {
    return this.config.url;
  }
  async request(path: string, method = "GET", data?: unknown, contentType?: string) {
    const headers: Record<string, string> = { "X-Pierkit": "1" };
    if (this.config.token) headers.authorization = "Bearer " + this.config.token;
    if (data !== undefined) headers["content-type"] = contentType || "application/json";
    const response = await fetch(this.url + (path.startsWith("/_pk/") ? path : management + path), {
      method,
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(path.endsWith("export") ? 600_000 : 90_000),
      body:
        data === undefined
          ? undefined
          : Buffer.isBuffer(data)
            ? new Uint8Array(data)
            : JSON.stringify(data),
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as { error?: string; code?: string } | null;
      throw new Problem(
        response.status,
        body?.error || `Host returned HTTP ${response.status}.`,
        body?.code,
      );
    }
    return response;
  }
  async api<T = unknown>(path: string, method = "GET", data?: unknown): Promise<T> {
    return (await this.request(path, method, data)).json() as Promise<T>;
  }
  app(ref?: string, local = false) {
    const url = new URL(this.url);
    if (ref?.includes("://")) {
      const appUrl = new URL(ref);
      const suffix = url.hostname.replace(/^console\./, "");
      ensure(appUrl.hostname.endsWith("." + suffix), "App URL is not on this host. Use the app name.");
      ref = appUrl.hostname.slice(0, -suffix.length - 1);
    }
    if (!ref) {
      const cfg = project(process.cwd());
      if (local) ref = cfg.name;
      else {
        ensure(cfg.server === this.url || !cfg.server, "This project is bound to another server.");
        ensure(cfg.id, "No deploy binding. Specify the app name or deploy first.");
        ref = cfg.id;
      }
    }
    ensure(/^[\w-]{1,100}$/.test(ref), "Invalid app name or ID.");
    return "apps/" + ref;
  }
  async download(path: string, file: string) {
    const response = await this.request(path);
    ensure(response.body, "Empty download.");
    const tmp = file + "." + random(8) + ".tmp";
    try {
      await pipeline(
        Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]),
        createWriteStream(tmp, { flags: "wx", mode: 0o600 }),
      );
      renameSync(tmp, file);
    } finally {
      rmSync(tmp, { force: true });
    }
    return { file };
  }
}
