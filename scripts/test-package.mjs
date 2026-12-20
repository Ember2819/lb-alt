import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const temp = mkdtempSync(join(tmpdir(), "pierkit-package-"));
const archive = resolve("dist/install/pierkit.tgz");
const env = { ...process.env, PIERKIT_URL: "", PIERKIT_TOKEN: "", PIERKIT_HOME: join(temp, "config") };
const run = (cwd, ...args) =>
  execFileSync(process.execPath, args, { cwd, env, encoding: "utf8", timeout: 120000 });
try {
  run(
    temp,
    process.env.npm_execpath,
    "install",
    "--prefix",
    temp,
    "--no-audit",
    "--no-fund",
    "--ignore-scripts",
    archive,
  );
  const cli = join(temp, "node_modules/pierkit/dist/cli/main.js");
  assert.match(run(temp, cli, "docs", "server"), /api\.mutation/);
  for (const template of ["board", "blank", "guestbook", "todo", "dashboard"]) {
    const name = "test-" + template;
    run(temp, cli, "new", name, "--template", template, "--no-git");
    const cwd = join(temp, name);
    const check = JSON.parse(run(cwd, cli, "check", "--json"));
    assert.ok(check.ok && check.manifest.name);
    assert.ok(JSON.parse(run(cwd, cli, "source", "files", "--json")).includes("client/index.tsx"));
    console.log(`Installed CLI checked ${template}: ${check.manifest.name}`);
  }
} finally {
  rmSync(temp, { force: true, recursive: true });
}
