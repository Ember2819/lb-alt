import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fixture, owner, consoleHost, routes } from "./fixture.mjs";
import { Domains } from "../dist/host/domains.js";
import { Apps } from "../dist/host/apps.js";
import { Store } from "../dist/host/store.js";
import { Gateway } from "../dist/host/gateway.js";
import { AppDatabase } from "../dist/runtime/database.js";
import { random } from "../dist/runtime/crypto.js";
const todo = "tasks.apps.test";
const other = "other@example.com";
const starter = (name) =>
  JSON.parse(readFileSync(new URL("../dist/host/starters/" + name + ".json", import.meta.url), "utf8"))
    .artifact;
const publicMode = { mode: "public", allow: [] };
const rpc = (host, cookie, name, data = {}) => host.call(todo, "/_pk/" + name, { cookie, data });
test("private by default, host-bound sessions and immediate allowlist revocation", async (t) => {
  const h = await fixture(t);
  const { id, version, url } = await h.starter("tasks");
  assert.equal(url, h.url(todo));
  const ask = async (host) =>
    (await fetch(`http://127.0.0.1:${h.internal}/allow?domain=${host}`)).status;
  assert.equal(await ask(todo), 200);
  assert.equal(await ask(consoleHost), 200);
  assert.equal(await ask("unassigned.apps.test"), 403);
  assert.equal(await ask("sub." + todo), 403);
  assert.equal((await h.call(id + ".apps.test", "/")).status, 400);
  assert.equal((await h.call(todo, "/")).status, 303);
  for (const path of ["/_pk/client.js?v=" + version, "/_pk/session", "/_pk/files", "/_pk/events"]) {
    assert.equal(
      (await h.call(todo, path, { headers: { "x-pierkit-dev": "alice" } })).status,
      401,
      path,
    );
  }
  assert.equal((await rpc(h, undefined, "queries/tasks")).status, 401);
  const code = await h.call(todo, "/_pk/code", { data: { email: other } });
  assert.equal(code.status, 200);
  assert.equal(h.mail.length, 0);
  const guestRequest = await h.call(todo, "/_pk/request", { data: { email: other } });
  assert.equal(guestRequest.status, 200);
  assert.equal((await h.manage("apps/tasks/users")).body[0].decision, "pending");
  const cookie = await h.login(todo);
  assert.equal((await h.call(todo, "/", { cookie })).status, 200);
  assert.equal((await h.call(consoleHost, routes + "apps", { cookie })).status, 401);
  const row = (await rpc(h, cookie, "mutations/add", { title: "private" })).body.value;
  assert.equal(row.title, "private");
  const access = await h.manage("apps/tasks/access", {
    data: { policy: { mode: "private", allow: [other] } },
  });
  assert.equal(access.status, 200);
  assert.equal((await rpc(h, cookie, "queries/tasks")).status, 401);
  assert.equal((await h.manage("apps/tasks/lifecycle", { data: { action: "archive" } })).status, 200);
  assert.equal(await ask(todo), 403);
  assert.equal((await h.call(todo, "/")).status, 404);
  assert.equal((await h.manage("apps/tasks/lifecycle", { data: { action: "restore" } })).status, 200);
  assert.equal((await h.manage("apps/tasks")).body.stats.rows, 1);
});
test("one-time codes are scoped, limited, expiring and separated from CLI login", async (t) => {
  const h = await fixture(t);
  await h.starter("tasks");
  const send = (host, email, cli = false) => h.call(host, "/_pk/code", { data: { email, cli } });
  const verify = (host, email, code, cli = false) =>
    h.call(host, "/_pk/verify", { data: { email, cli, code } });
  const first = await send(consoleHost, owner);
  assert.equal(first.status, 200);
  const code = h.mail.at(-1).code;
  assert.equal((await send(consoleHost, owner)).status, 429);
  assert.equal((await verify(todo, owner, code)).status, 401);
  assert.equal((await verify(consoleHost, owner, code, true)).status, 401);
  const result = await verify(consoleHost, owner, code);
  assert.ok(result.cookie);
  assert.equal((await verify(consoleHost, owner, code)).status, 401);
  await send(consoleHost, owner, true);
  const cli = await verify(consoleHost, owner, h.mail.at(-1).code, true);
  assert.ok(cli.body.token.startsWith("pk_"));
  assert.equal(cli.cookie, undefined);
  assert.equal((await h.manage("me", { token: cli.body.token })).body.actor.role, "admin");
  await send(todo, owner);
  const correct = h.mail.at(-1).code;
  for (let i = 0; i < 5; i++)
    assert.equal((await verify(todo, owner, correct === "000000" ? "111111" : "000000")).status, 401);
  assert.equal((await verify(todo, owner, correct)).status, 401);
  await h.starter("another");
  const host = "another.apps.test";
  await send(host, owner);
  h.gateway.store.db.exec("UPDATE challenges SET expires=0");
  assert.equal((await verify(host, owner, h.mail.at(-1).code)).status, 401);
});
test("console rejects cross-site actions and only validated input is used", async (t) => {
  const h = await fixture(t);
  const cookie = await h.login(consoleHost);
  const data = { name: "tool", role: "builder" };
  assert.equal((await h.call(consoleHost, routes + "tokens", { data, cookie, api: false })).status, 403);
  assert.equal(
    (await h.call(consoleHost, routes + "tokens", { data, cookie, headers: { origin: h.url(todo) } }))
      .status,
    403,
  );
  assert.equal(
    (
      await h.call(consoleHost, routes + "tokens", {
        data,
        cookie,
        headers: { "sec-fetch-site": "same-site" },
      })
    ).status,
    403,
  );
  assert.equal((await h.call(consoleHost, routes + "tokens", { data, cookie })).status, 201);
  assert.equal((await h.call(consoleHost, "/_pk/logout", { cookie, data: {} })).status, 200);
  assert.equal((await h.call(consoleHost, routes + "me", { cookie })).status, 401);
  for (const name of [
    "admin",
    "console",
    "../../bad",
    "bad.host",
    "1_2",
    "www",
    "-foo",
    "foo-",
    "xn--demo",
    "A",
    "",
  ]) {
    assert.equal((await h.manage("starter", { data: { name, template: "todo" } })).status, 400, name);
  }
});
test("builder and app credentials cannot manage unrelated apps, policies or other tokens", async (t) => {
  const h = await fixture(t);
  const adminApp = await h.starter("tasks");
  const { token, id } = (await h.manage("tokens", { data: { name: "builder", role: "builder" } })).body;
  const builder = (path, data) => h.manage(path, { data, token });
  assert.equal((await builder("apps/tasks")).status, 404);
  assert.equal((await builder("tokens")).status, 403);
  assert.equal((await builder("audit")).status, 403);
  const app = (await builder("starter", { name: "agent", template: "blank" })).body;
  assert.equal((await builder("apps")).body.length, 1);
  assert.equal((await builder("apps/agent")).status, 200);
  const scoped = (await h.manage("tokens", { data: { name: "ci", role: "app", app: app.id } })).body;
  const ci = (path, data) => h.manage(path, { token: scoped.token, data });
  assert.equal((await ci("apps/agent/access", { policy: publicMode })).status, 403);
  assert.equal((await ci("apps/agent/source")).status, 403);
  assert.equal((await ci("apps/agent/users")).status, 403);
  assert.equal((await ci("apps/" + adminApp.id + "/logs")).status, 404);
  assert.equal((await ci("starter", { name: "nope", template: "blank" })).status, 403);
  const deploy = { name: app.slug, id: app.id, artifact: starter("todo") };
  assert.equal((await ci("deploy", { ...deploy, policy: publicMode })).status, 403);
  assert.equal((await ci("deploy", deploy)).status, 201);
  assert.equal((await builder("deploy", { ...deploy, id: adminApp.id, name: "tasks" })).status, 409);
  assert.equal((await h.manage("tokens/" + id, { method: "DELETE" })).status, 200);
  assert.equal((await builder("apps/agent")).status, 401);
  assert.equal((await ci("apps/agent")).status, 200);
});
test("guest sessions, two users, storage isolation, upgrade and DB snapshots", async (t) => {
  const h = await fixture(t);
  const original = await h.starter("tasks", "todo", publicMode);
  const a = await h.call(todo, "/_pk/session");
  const b = await h.call(todo, "/_pk/session");
  const task = (await rpc(h, a.cookie, "mutations/add", { title: "my task" })).body.value;
  assert.equal((await rpc(h, b.cookie, "queries/tasks")).body.value.length, 0);
  assert.equal((await rpc(h, b.cookie, "mutations/toggle", { id: task.id })).status, 404);
  const post = async (visibility) =>
    h.call(todo, "/_pk/files?name=example.svg&visibility=" + visibility, {
      method: "POST",
      cookie: a.cookie,
      raw: "<svg/>",
      type: "image/svg+xml",
    });
  assert.equal((await post("private")).status, 403);
  const artifact = starter("todo");
  artifact.server += "\n__pierkit.default.guestUploads=true;";
  const deployment = await h.manage("deploy", { data: { id: original.id, name: "tasks", artifact } });
  assert.equal(deployment.status, 201);
  const privateFile = await post("private");
  assert.equal(privateFile.status, 201);
  const file = privateFile.body.url;
  assert.equal((await h.call(todo, file, { cookie: b.cookie })).status, 404);
  const shared = await post("shared");
  const get = await h.call(todo, shared.body.url, { cookie: b.cookie });
  assert.equal(get.text, "<svg/>");
  assert.equal(get.headers["content-type"], "application/octet-stream");
  assert.match(get.headers["content-disposition"], /attachment/);
  assert.equal(
    (await h.call(todo, shared.body.url, { cookie: b.cookie, method: "DELETE" })).status,
    404,
  );
  const signed = await h.login(todo, owner, a.cookie);
  assert.equal((await rpc(h, a.cookie, "queries/tasks")).status, 401);
  assert.equal((await h.call(todo, file, { cookie: signed })).status, 200);
  const rows = (await rpc(h, signed, "queries/tasks")).body.value;
  assert.equal(rows[0].id, task.id);
  assert.notEqual(rows[0].owner, task.owner);
  const snapshot = await h.manage("apps/tasks/db/export");
  const path = join(h.dir, "export.sqlite");
  writeFileSync(path, snapshot.bytes);
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    assert.equal(db.prepare("pragma integrity_check").get().integrity_check, "ok");
    assert.equal(db.prepare("SELECT count(*) n FROM files").get().n, 2);
    assert.equal(db.prepare("SELECT count(*) n FROM records").get().n, 1);
  } finally {
    db.close();
  }
});
test("failed deploys preserve the current version, secrets, source, and schema", async (t) => {
  const h = await fixture(t);
  const { id, version } = await h.starter("tasks", "todo");
  const cookie = await h.login(todo);
  await rpc(h, cookie, "mutations/add", { title: "keep me" });
  const deploy = (artifact, opts = {}) =>
    h.manage("deploy", { data: { name: "tasks", id, artifact, ...opts } });
  const secret = "hidden-" + random();
  const env = await h.manage("apps/tasks/env", { data: { set: { API_KEY: secret } } });
  assert.deepEqual(env.body, ["API_KEY"]);
  assert.equal((await deploy({ ...starter("todo"), server: "bad javascript!" })).status, 400);
  assert.equal((await deploy(starter("board"))).status, 409);
  assert.equal((await h.manage("apps/tasks")).body.version, version);
  assert.equal((await rpc(h, cookie, "queries/tasks")).body.value[0].title, "keep me");
  const next = await deploy(starter("todo"), { expected: version });
  assert.equal(next.status, 201);
  assert.notEqual(next.body.version, version);
  assert.equal((await deploy(starter("todo"), { expected: version })).status, 409);
  assert.equal((await h.manage("apps/tasks/source")).status, 409);
  assert.equal((await h.manage("apps/tasks/source?stale=1")).status, 200);
  assert.equal((await h.manage("apps/tasks/rollback", { data: { version } })).status, 200);
  assert.equal(h.gateway.store.env(id).API_KEY, secret);
  assert.equal((await h.manage("apps/tasks")).text.includes(secret), false);
  assert.equal((await h.manage("apps/tasks/logs")).text.includes(secret), false);
  assert.ok(!h.gateway.store.db.prepare("SELECT env FROM apps WHERE id=?").get(id).env.includes(secret));
  assert.equal((await deploy(starter("blank"), { drop: { tasks: 1 } })).status, 201);
  assert.equal((await h.manage("apps/tasks")).body.stats.rows, 0);
});
test("authorized domain proof gates routing; removing an alias revokes host-bound access", async (t) => {
  const h = await fixture(t);
  const app = await h.starter("tasks");
  const host = "team.example.org";
  const domains = new Domains(h.gateway.store, async () => []);
  const draft = await domains.manage(app, "POST", host);
  assert.equal((await h.call(host, "/")).status, 404);
  assert.equal((await domains.manage(app, "PUT", host)).status, "pending_dns");
  const verified = new Domains(h.gateway.store, async () => [[draft.proof]]);
  assert.equal((await verified.manage(app, "PUT", host)).status, "active");
  const cookie = await h.login(host);
  assert.equal((await h.call(host, "/", { cookie })).status, 200);
  assert.equal((await h.call(todo, "/", { cookie })).status, 303);
  await verified.manage(app, "DELETE", host);
  assert.equal((await h.call(host, "/", { cookie })).status, 404);
  assert.equal(
    h.gateway.store.db.prepare("select count(*) n from sessions where host=?").get(host).n,
    0,
  );
});
test("an activation interrupted between database commits is finished on restart", async (t) => {
  const h = await fixture(t);
  const first = await h.starter("tasks");
  const store = h.gateway.store;
  const save = store.save;
  const errorLog = t.mock.method(console, "error", () => {});
  store.save = () => {
    throw new Error("simulated interruption");
  };
  const result = await h.manage("deploy", {
    data: { name: "tasks", id: first.id, artifact: starter("board") },
  });
  assert.equal(result.status, 500);
  assert.equal(errorLog.mock.callCount(), 1);
  errorLog.mock.restore();
  store.save = save;
  assert.equal(store.db.prepare("SELECT count(*) n FROM pending").get().n, 1);
  await h.gateway.close();
  const next = new Gateway(h.dir, h.config);
  try {
    const app = next.store.app("tasks");
    assert.notEqual(app.version, first.version);
    assert.equal(app.title, "Team inbox");
    assert.equal(next.store.db.prepare("SELECT count(*) n FROM pending").get().n, 0);
    await next.apps.use(app, (_, active) => assert.equal(active.engine.db.tables()[0].name, "requests"));
  } finally {
    await next.close();
  }
});
test("persistence reopens with the original key and never silently accepts key loss", async (t) => {
  const h = await fixture(t);
  const app = await h.starter("tasks");
  await h.gateway.close();
  assert.throws(() => new Store(h.dir, { ...h.config, key: random() }), /Master key/);
  const store = new Store(h.dir, h.config);
  const apps = new Apps(store);
  const db = new AppDatabase(join(h.dir, "apps", app.id + ".sqlite"));
  assert.equal(db.tables()[0].name, "tasks");
  db.close();
  await apps.shutdown();
  store.db.close();
});

test("read-only credentials expose one app's diagnostics and reject writes and source", async (t) => {
  const h = await fixture(t);
  const app = await h.starter("tasks");
  await h.starter("another");
  const tokenSpec = { name: "Diagnostics", role: "viewer" };
  assert.equal((await h.manage("tokens", { data: tokenSpec })).status, 400);
  const { token } = (await h.manage("tokens", { data: { ...tokenSpec, app: app.id } })).body;
  const read = (path, options) => h.manage(path, { token, ...options });
  assert.equal((await read("apps")).body.length, 1);
  for (const path of ["", "/logs", "/db/rows", "/history", "/files"])
    assert.equal((await read("apps/tasks" + path)).status, 200);
  for (const path of ["apps/tasks/source", "apps/tasks/users", "tokens", "audit"]) {
    assert.equal((await read(path)).status, 403);
  }
  assert.equal((await read("apps/another")).status, 404);
  for (const path of [
    "deploy",
    "starter",
    "apps/tasks/env",
    "apps/tasks/rollback",
    "apps/tasks/files",
    "apps/tasks/lifecycle",
  ]) {
    assert.equal((await read(path, { data: {} })).status, 403);
  }
  assert.equal((await read("apps/tasks/files/some-file", { method: "DELETE" })).status, 403);
  assert.equal((await read("logout", { data: {} })).status, 200);
  assert.equal((await read("me")).status, 401);
});
test("authenticated previews expire immediately at their deadline and can be retained with data intact", async (t) => {
  const h = await fixture(t);
  const data = { name: "tasks", artifact: starter("todo"), expiresIn: 2 };
  const made = await h.manage("deploy", { data });
  assert.equal(made.status, 201, made.text);
  assert.ok(made.body.expiresAt > Date.now() + 3600000);
  const cookie = await h.login(todo);
  await rpc(h, cookie, "mutations/add", { title: "keep" });
  const update = await h.manage("deploy", { data: { id: made.body.id, ...data } });
  assert.equal(update.status, 409);
  const rerun = await h.manage("deploy", { data: { id: made.body.id, ...data, expiresIn: undefined } });
  assert.equal(rerun.body.expiresAt, made.body.expiresAt);
  h.gateway.store.db.prepare("UPDATE previews SET expires=?").run(Date.now() - 1);
  assert.equal((await h.call(todo, "/", { cookie })).status, 404);
  assert.equal((await h.manage("apps/tasks")).body.status, "archived");
  assert.equal((await fetch(`http://127.0.0.1:${h.internal}/allow?domain=${todo}`)).status, 403);
  const claim = () => h.manage("apps/tasks/lifecycle", { data: { action: "claim" } });
  const retained = await claim();
  assert.equal(retained.body.status, "active");
  assert.equal(retained.body.expiresAt, null);
  assert.equal((await h.manage("apps/tasks")).body.stats.rows, 1);
  assert.equal((await h.call(todo, "/", { cookie })).status, 303);
  assert.equal((await claim()).status, 409);
});

test("shared runtime bytes are served only to authorized tabs and stay out of saved releases", async (t) => {
  const h = await fixture(t);
  const { id, version } = await h.starter("studio", "dashboard");
  const host = "studio.apps.test";
  const original = h.gateway.store.release(h.gateway.store.app(id));
  const { artifact } = original;
  assert.equal(artifact.format, 2);
  assert.match(artifact.client, /__pierkitV1\.client/);
  assert.match(artifact.server, /__pierkitV1\.server/);
  assert.doesNotMatch(artifact.client, /\/_pk\/session/);
  assert.doesNotMatch(artifact.css, /--pk-bg:/);

  const cookie = await h.login(host);
  const get = (path) => h.call(host, path, { cookie });
  const { runtime } = (await get("/_pk/session")).body;
  assert.match(runtime, /^[0-9a-f]{20}$/);
  const script = "/_pk/client.js?v=" + version + "&boot=1&r=";
  const style = "/_pk/style.css?v=" + version + "&r=";
  for (const path of [script, style]) {
    assert.equal((await h.call(host, path + runtime)).status, 401);
    assert.equal((await h.call(host, path + "previous")).status, 401);
    const res = await get(path + runtime);
    assert.equal(res.status, 200);
    assert.match(res.headers["cache-control"], /no-store/);
  }
  assert.match((await get(script + runtime)).text, /\/_pk\/session/);
  assert.match((await get(style + runtime)).text, /--pk-bg:/);
  assert.equal((await get(script + "previous")).text, "location.reload();");
  assert.equal((await get(style + "previous")).status, 409);
  assert.equal((await get("/_pk/session")).body.version, version);
  assert.deepEqual(h.gateway.store.release(h.gateway.store.app(id)), original);
  assert.equal(h.gateway.store.history(id).length, 1);
  assert.equal((await h.manage("apps/studio/source")).body.version, version);
  assert.equal(
    (await h.manage("deploy", { data: { name: "studio", id, artifact: { ...artifact, format: 99 } } }))
      .status,
    400,
  );
});
