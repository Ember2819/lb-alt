import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { join, resolve } from "node:path";
import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { fixture, owner, consoleHost } from "./fixture.mjs";
import { listen } from "../dist/host/gateway.js";
import { scaffold } from "../dist/cli/scaffold.js";

// Pass the console's virtual host through a private loopback origin.
async function connect(t, h, token, ...args) {
  const proxy = createServer((req, res) => {
    const upstream = request(
      {
        host: "127.0.0.1",
        port: h.port,
        path: req.url,
        method: req.method,
        headers: { ...req.headers, host: consoleHost + ":" + h.port },
      },
      (r) => {
        res.writeHead(r.statusCode, r.headers);
        r.pipe(res);
      },
    );
    upstream.on("error", () => res.destroy());
    req.pipe(upstream);
  });
  const port = await listen(proxy, 0);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve("dist/cli/main.js"), "mcp", ...args],
    env: {
      PIERKIT_TOKEN: token,
      PIERKIT_URL: "http://127.0.0.1:" + port,
      TMPDIR: h.dir,
    },
  });
  const client = new Client({ name: "pierkit-tests", version: "1.0.0" });
  t.after(async () => {
    await client.close();
    proxy.close();
  });
  await client.connect(transport);
  const names = (await client.listTools()).tools.map((t) => t.name);
  const call = async (name, args = {}, error = false) => {
    const result = await client.callTool({ name: "pierkit_" + name, arguments: args });
    const text = result.content[0].text;
    assert.equal(text.includes(token), false);
    assert.equal(!!result.isError, error, text.slice(0, 250));
    return JSON.parse(text);
  };
  return { call, names };
}
test("native MCP serves real clients, deploys the selected project and invokes published tools", async (t) => {
  const h = await fixture(t);
  const dir = join(h.dir, "demo");
  scaffold(dir, "blank", false);
  const builder = h.gateway.store.token(owner, "builder", "mcp", null, 1);
  const { call, names } = await connect(t, h, builder.token, "--project", dir);
  assert.ok(names.includes("pierkit_deploy"));
  const app = "checklist";
  const { version } = await call("create", { name: app, template: "todo" });
  assert.equal((await call("list")).apps[0].slug, app);
  const catalog = await call("tools", { app });
  assert.equal(catalog.version, version);
  assert.equal(catalog.tools.length, 2);
  const invocation = { app, version, group: "mutations", name: "add", args: { title: "from MCP" } };
  await call("call", invocation);
  assert.equal(
    (await call("call", { app, version, group: "queries", name: "tasks" })).value[0].title,
    "from MCP",
  );
  assert.equal((await call("rows", { app, table: "tasks" })).rows[0].title, "from MCP");
  assert.equal((await call("monitor", { app })).apps[0].daily[0].writes, 1);
  assert.equal((await call("call", { ...invocation, name: "remove" }, true)).status, 404);
  assert.equal((await call("call", { ...invocation, version: "v_other" }, true)).status, 409);
  const deployed = await call("deploy");
  assert.equal(JSON.parse(readFileSync(join(dir, "pierkit.json"))).id, deployed.id);
  assert.match((await call("deploy", {}, true)).message, /live version/);
  assert.equal((await call("history", { app: "demo" }))[0].id, deployed.version);
  assert.equal((await call("inspect", { app })).version, version);
  await call("user", { app, email: owner, action: "deny" });
  assert.equal((await call("call", invocation, true)).status, 403);
  await call("allow", { app, allow: [owner] });
  await call("user", { app, email: owner, action: "approve" });
  await call("call", invocation);
});
test("tools tokens are confined to one app and revocation takes effect while queued", async (t) => {
  const h = await fixture(t);
  const app = "scoped";
  const { id, version } = await h.starter(app, "todo");
  await h.starter("other", "todo");
  const { token, id: tokenId } = (
    await h.manage("tokens", { data: { app, role: "tools", name: "Task assistant" } })
  ).body;
  const { names, call } = await connect(t, h, token);
  assert.deepEqual(names.sort(), [
    "pierkit_call",
    "pierkit_list",
    "pierkit_mutations_add",
    "pierkit_queries_tasks",
    "pierkit_tools",
  ]);
  assert.equal((await call("list")).apps.length, 1);
  assert.equal((await call("tools", { app: "other" }, true)).status, 404);
  for (const path of [
    "apps/scoped",
    "apps/scoped/db/rows",
    "monitor",
    "tokens",
    "audit",
    "apps/scoped/files",
    "apps/scoped/logs",
  ]) {
    assert.equal((await h.manage(path, { token })).status, 403);
  }
  assert.equal((await h.manage("deploy", { token, data: {} })).status, 403);
  const query = { group: "queries", name: "tasks", version };
  assert.deepEqual((await call("call", { app, ...query })).value, []);
  await call("mutations_add", { title: "direct call" });
  assert.equal((await call("queries_tasks")).value[0].title, "direct call");
  const gate = Promise.withResolvers();
  const busy = h.gateway.apps.update(h.gateway.store.app(id), () => gate.promise);
  const pending = h.manage("apps/scoped/tools", { token, data: query });
  try {
    // The second request on this scope is waiting behind the first.
    for (let i = 0; i < 100 && h.gateway.apps.queues.get(app)?.size !== 2; i++)
      await new Promise((r) => setTimeout(r, 5));
    assert.equal(h.gateway.apps.queues.get(app)?.size, 2);
    await h.manage("tokens/" + tokenId, { method: "DELETE" });
  } finally {
    gate.resolve();
    await busy;
  }
  assert.equal((await pending).status, 401);
  assert.equal((await call("tools", { app }, true)).status, 401);
});
test("monitor and read-only MCP respect scope and do not wake apps", async (t) => {
  const h = await fixture(t, { workerIdleSeconds: 0 });
  const a = await h.starter("mine");
  await h.starter("outside");
  const { token } = h.gateway.store.token(owner, "viewer", "readonly", a.id, 1);
  const { names, call } = await connect(t, h, token);
  assert.ok(!names.includes("pierkit_call") && !names.includes("pierkit_deploy"));
  const info = await call("monitor");
  assert.equal(info.resources, undefined);
  assert.equal(info.apps.length, 1);
  assert.equal(info.apps[0].state, "sleeping");
  assert.ok(info.apps[0].database > 0);
  assert.equal(info.apps[0].rss, 0);
  assert.equal(h.gateway.apps.resources.warm, 0);
  assert.equal((await h.manage("monitor?app=outside", { token })).status, 404);
  assert.equal((await h.manage("apps/mine/tools", { token })).status, 403);
  const read = await connect(t, h, h.token, "--read-only");
  assert.ok(read.names.includes("pierkit_tools"));
  assert.ok(
    !read.names.includes("pierkit_allow") &&
      !read.names.includes("pierkit_call") &&
      !read.names.includes("pierkit_create"),
  );
});
