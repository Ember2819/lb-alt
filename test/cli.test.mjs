import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { fixture as hostFixture, watchCli } from "./fixture.mjs";

const cli = resolve("dist/cli/main.js");
const run = promisify(execFile);
async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}
function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), "pierkit-cli-"));
  const servers = new Set();
  t.after(async () => {
    try {
      for (const close of servers) await close();
    } finally {
      rmSync(cwd, { force: true, recursive: true });
    }
  });
  const env = { ...process.env, PIERKIT_URL: "", PIERKIT_TOKEN: "", PIERKIT_HOME: join(cwd, "config") };
  const call = async (...args) => {
    const result = await run(process.execPath, [cli, ...args, "--json"], { cwd, env, timeout: 25000 });
    return JSON.parse(result.stdout);
  };
  const dev = async () => {
    const port = await freePort();
    const proc = spawn(process.execPath, [cli, "dev", "--port", String(port)], {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const ended = once(proc, "exit");
    let log = "";
    proc.stdout.on("data", (chunk) => {
      log += chunk;
    });
    proc.stderr.on("data", (chunk) => {
      log += chunk;
    });
    async function wait(text) {
      for (let i = 0; i < 300; i++) {
        if (log.includes(text)) return;
        if (proc.exitCode !== null) break;
        await delay(50);
      }
      assert.fail(`Dev output missing ${text}\n${log}`);
    }
    const close = async () => {
      servers.delete(close);
      if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGTERM");
      const timer = setTimeout(() => proc.kill("SIGKILL"), 8000);
      try {
        const [status] = await ended;
        assert.equal(status, 0, log);
      } finally {
        clearTimeout(timer);
      }
    };
    servers.add(close);
    await wait("Watching for changes.");
    return { wait, close, port };
  };
  return { cwd, call, dev, file: (path) => join(cwd, path) };
}

test("CLI preserves existing instructions, checks types and keeps private files out", async (t) => {
  const { call, file } = fixture(t);
  writeFileSync(file("AGENTS.md"), "My team instructions.\n");
  writeFileSync(file(".gitignore"), "public/internal.txt\nserver/test.json\n");
  await call("init", "--name", "project", "--template", "todo", "--no-git");
  assert.match(readFileSync(file("AGENTS.md"), "utf8"), /^My team instructions\.[\s\S]+Pierkit/);
  assert.ok(!existsSync(file(".git")));
  await assert.rejects(call("init", "--name", "other"), /empty directory/);
  writeFileSync(file(".env.server"), "API_KEY=never-include-this\n");
  writeFileSync(file("public/internal.txt"), "never-include-this");
  writeFileSync(file("public/notes.txt"), "site text");
  writeFileSync(file("server/test.json"), '{"secret":"never-include-this"}');
  writeFileSync(file("client/.gitignore"), "unshared.ts\n");
  writeFileSync(file("client/unshared.ts"), "// never-include-this\n");
  const files = await call("source", "files");
  assert.deepEqual(files.sort(), [
    "client/index.tsx",
    "public/favicon.svg",
    "public/notes.txt",
    "server/index.ts",
  ]);
  const { file: built } = await call("build");
  const artifact = JSON.parse(readFileSync(file(built), "utf8"));
  assert.deepEqual(Object.keys(artifact.assets).sort(), ["favicon.svg", "notes.txt"]);
  assert.ok(!JSON.stringify(artifact).includes("never-include-this"));
  assert.ok(artifact.css.includes("tailwindcss"));
  writeFileSync(
    file("client/bad.ts"),
    'import {createClient} from "pierkit/client";\nimport type app from "../server/index";\nconst client=createClient<typeof app>();\nclient.mutate("add",{title:12});\nclient.query("missing");\n',
  );
  await assert.rejects(
    call("check"),
    (e) =>
      e.stderr.includes("Type 'number' is not assignable to type 'string'") &&
      e.stderr.includes("missing"),
  );
  rmSync(file("client/bad.ts"));
  assert.equal((await call("check")).ok, true);
  await assert.rejects(
    call("deploy", "--made-up"),
    (e) => JSON.parse(e.stderr).code === "commander.unknownOption",
  );
});
test("CLI drives two identities, hot reload, private storage and a persistent dev database", async (t) => {
  const { file, call, dev } = fixture(t);
  await call("init", "--template", "todo", "--name", "cli-test", "--no-git");
  await assert.rejects(call("inspect", "--local"), /Run pierkit dev/);
  const server = await dev();
  await assert.rejects(call("dev", "--port", String(await freePort())), /already running/);
  const add = await call("call", "mutation", "add", '{"title":"Alice only"}', "--as", "alice");
  assert.equal(add.title, "Alice only");
  assert.deepEqual(await call("call", "query", "tasks", "--as", "bob"), []);
  assert.equal((await call("call", "query", "tasks", "--as", "alice"))[0].id, add.id);
  await assert.rejects(
    call("call", "mutation", "remove", JSON.stringify({ id: add.id }), "--as", "bob"),
    /unavailable/,
  );
  await assert.rejects(call("call", "mutation", "add", '{"title":12}'), /title/);
  assert.equal((await call("db", "list", "--local"))[0].count, 1);
  assert.equal((await call("db", "dump", "--local", "--table", "tasks")).rows[0].id, add.id);
  writeFileSync(file("manual.txt"), "private bytes");
  const stored = await call("storage", "put", "manual.txt", "--local");
  assert.equal(stored.visibility, "private");
  await call("storage", "get", stored.key, "--local", "--out", "restored.txt");
  assert.equal(readFileSync(file("restored.txt"), "utf8"), "private bytes");
  await call("db", "export", "--local", "--out", "export.sqlite");
  if (process.platform !== "win32") assert.equal(statSync(file("export.sqlite")).mode & 0o777, 0o600);
  const db = new DatabaseSync(file("export.sqlite"), { readOnly: true });
  try {
    assert.equal(db.prepare("SELECT count(*) AS n FROM files").get().n, 1);
  } finally {
    db.close();
  }
  const original = readFileSync(file("server/index.ts"), "utf8");
  appendFileSync(file("server/index.ts"), "\nwrong syntax here!");
  await server.wait("Build failed.");
  assert.equal((await call("inspect", "--local")).title, "My list");
  writeFileSync(file("server/index.ts"), original.replace("My list", "Updated list"));
  await server.wait("Rebuilt");
  assert.equal((await call("inspect", "--local")).title, "Updated list");
  await server.close();
  assert.equal(existsSync(file(".pierkit/dev.json")), false);
  const restarted = await dev();
  try {
    assert.equal((await call("call", "query", "tasks"))[0].id, add.id);
    assert.equal((await call("storage", "list", "--local"))[0].key, stored.key);
  } finally {
    await restarted.close();
  }
});

test("the offline SDK tutorial is a working full-stack app", async (t) => {
  const { file, call } = fixture(t);
  await call("init", "--name", "tutorial", "--template", "blank", "--no-git");
  const { topics } = await call("docs", "topics");
  assert.ok(["server", "client", "database"].every((s) => topics.includes(s)));
  for (const side of ["server", "client"]) {
    const { docs } = await call("docs", side);
    const sample = docs.split("```")[1].split("\n").slice(1).join("\n");
    writeFileSync(file(side + "/index.ts" + (side === "client" ? "x" : "")), sample);
  }
  const { manifest } = await call("check");
  assert.equal(manifest.name, "Notes");
  assert.equal(manifest.requireSignIn, true);
  assert.deepEqual(manifest.schema.notes.indexes.by_author, ["author", "createdAt"]);
});

test(
  "preview --watch reuses one isolated preview without replaying settings",
  { timeout: 40000 },
  async (t) => {
    const kit = await hostFixture(t);
    const { cwd, call, file } = fixture(t);
    await call("init", "--name", "demo", "--template", "blank", "--no-git");
    const binding = readFileSync(file("pierkit.json"), "utf8");
    writeFileSync(file(".env.server"), "COLOR=red\n");
    const watcher = await watchCli(
      t,
      kit,
      cwd,
      "preview",
      "--public",
      "--env-file",
      ".env.server",
      "--save-source",
    );
    try {
      const initial = await watcher.result();
      assert.equal(kit.gateway.store.env(initial.id).COLOR, "red");
      assert.equal(initial.policy.mode, "public");
      const path = "apps/" + initial.id;
      assert.equal(
        (await kit.manage(path + "/access", { data: { policy: { mode: "signed", allow: [] } } })).status,
        200,
      );
      assert.equal((await kit.manage(path + "/env", { data: { set: { COLOR: "blue" } } })).status, 200);
      writeFileSync(file(".env.server"), "COLOR=green\n");
      writeFileSync(file("public/note.txt"), "Updated");
      const next = await watcher.result();
      assert.equal(next.id, initial.id);
      assert.equal(next.url, initial.url);
      assert.equal(next.expiresAt, initial.expiresAt);
      assert.equal(next.policy.mode, "signed");
      assert.equal(kit.gateway.store.env(initial.id).COLOR, "blue");
      assert.equal((await kit.manage(path + "/source")).body.version, next.version);
      assert.equal(readFileSync(file("pierkit.json"), "utf8"), binding);
      assert.equal(kit.gateway.store.apps().length, 1);
      assert.equal(kit.gateway.store.history(initial.id).length, 2);
    } finally {
      assert.equal(await watcher.stop(), 0);
    }
  },
);
