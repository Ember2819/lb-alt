import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { request } from "node:http";
import { random } from "../dist/runtime/crypto.js";
import { settings } from "../dist/host/config.js";
import { Gateway, listen, prefix } from "../dist/host/gateway.js";

export const owner = "admin@example.com";
export const consoleHost = "console.apps.test";
export const routes = prefix;
export async function fixture(t, overrides = {}, providerRequest) {
  const dir = mkdtempSync(join(tmpdir(), "pierkit-host-"));
  const config = settings.parse({
    domain: "apps.test",
    admins: [owner],
    key: random(),
    smtp: { host: "unused", from: owner, port: 465 },
    ...overrides,
  });
  const mail = [];
  const mode = { local: false, httpPort: 0 };
  const gateway = new Gateway(
    dir,
    config,
    mode,
    providerRequest
      ? undefined
      : async (msg) => {
          mail.push(msg);
        },
    providerRequest,
  );
  const port = await listen(gateway.server, 0);
  mode.httpPort = port;
  const internal = await listen(gateway.internal, 0);
  t.after(async () => {
    await gateway.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const url = (host) => `http://${host}:${port}`;
  const call = (
    host,
    path,
    {
      data,
      method = data === undefined ? "GET" : "POST",
      headers = {},
      cookie,
      token,
      api = true,
      raw,
      type,
    } = {},
  ) =>
    new Promise((resolve, reject) => {
      const req = request(
        {
          host: "127.0.0.1",
          port,
          path,
          method,
          agent: false,
          headers: {
            Host: host + ":" + port,
            ...(api ? { "X-Pierkit": "1" } : {}),
            ...(data !== undefined || type ? { "Content-Type": type || "application/json" } : {}),
            ...(cookie ? { Cookie: cookie } : {}),
            ...(token ? { Authorization: "Bearer " + token } : {}),
            ...headers,
          },
        },
        (res) => {
          const chunks = [];
          res.on("data", (x) => chunks.push(x));
          res.on("error", reject);
          res.on("end", () => {
            const bytes = Buffer.concat(chunks);
            const text = bytes.toString();
            let body;
            try {
              body = JSON.parse(text);
            } catch {}
            resolve({
              status: res.statusCode,
              headers: res.headers,
              text,
              bytes,
              body,
              cookie: res.headers["set-cookie"]?.[0].split(";")[0],
            });
          });
        },
      );
      req.on("error", reject);
      req.end(raw ?? (data !== undefined ? JSON.stringify(data) : undefined));
    });
  const token = gateway.store.token(owner, "admin", "Test operator", null, 1).token;
  const manage = (path, options) => call(consoleHost, prefix + path, { token, ...options });
  const starter = async (name, template = "todo", policy, opts) => {
    const result = await manage("starter", { data: { name, template, policy }, ...opts });
    if (result.status !== 201) throw new Error(result.text);
    return result.body;
  };
  const login = async (host, email = owner, cookie) => {
    const send = await call(host, "/_pk/code", { data: { email } });
    if (send.status !== 200) throw new Error(send.text);
    const code = mail.findLast((m) => m.host === host && m.to === email)?.code;
    if (!code) throw new Error("No email arrived.");
    const result = await call(host, "/_pk/verify", { data: { email, code }, cookie });
    if (result.status !== 200) throw new Error(result.text);
    return result.cookie;
  };
  return { dir, config, gateway, port, internal, url, call, mail, token, manage, starter, login };
}
