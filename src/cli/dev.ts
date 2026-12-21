import { existsSync, readFileSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { random } from "../runtime/crypto.js";
import { ensure } from "../runtime/validation.js";
import { settings } from "../host/config.js";
import { Gateway, listen } from "../host/gateway.js";
import { atomic, compile, config, project, readEnv } from "./compiler.js";
import { watchProject } from "./watch.js";

export async function dev(dir: string, port: number, as: string) {
  ensure(
    Number.isInteger(port) && port >= 1024 && port <= 65535,
    "Choose a dev port from 1024 to 65535.",
  );
  const cfg = project(dir);
  config(dir);
  // Keep a filesystem lock for the process lifetime. A crash releases the lock,
  // so a stale dev.json never needs a manual override.
  const lock = new DatabaseSync(join(dir, ".pierkit/dev.lock"));
  try {
    lock.exec("BEGIN EXCLUSIVE");
  } catch {
    lock.close();
    throw new Error("A dev server is already running in this app. Stop it before starting another.");
  }
  try {
    await run(dir, cfg.name, port, as);
  } finally {
    lock.close();
  }
}
async function run(dir: string, name: string, port: number, as: string) {
  const data = join(dir, ".pierkit/data");
  const file = join(dir, ".pierkit/dev.json");
  const keyFile = join(dir, ".pierkit/dev.key");
  if (!existsSync(keyFile)) atomic(keyFile, random());
  const host = new Gateway(
    data,
    settings.parse({
      domain: "pierkit.test",
      admins: ["dev@example.test"],
      key: readFileSync(keyFile, "utf8"),
      smtp: { host: "127.0.0.1", port: 1, from: "dev@example.test" },
    }),
    { local: true, httpPort: port },
  );
  host.serve.localUser = as;
  const envFile = join(dir, ".env.server");
  let started = false;
  try {
    await watchProject(dir, true, async (superseded) => {
      try {
        const artifact = await compile(dir, true);
        if (superseded()) return;
        await host.deployLocal(name, artifact, existsSync(envFile) ? readEnv(envFile) : {});
      } catch (error) {
        if (!started) throw error;
        console.error("Build failed. Previous version still running.\n" + (error as Error).message);
        return;
      }
      if (started) {
        console.log("Rebuilt", new Date().toLocaleTimeString());
        return;
      }
      await listen(host.server, port);
      const url = "http://127.0.0.1:" + port;
      host.store.db.exec("DELETE FROM tokens");
      const token = host.store.token("dev@example.test", "admin", "Developer", null, 1);
      atomic(file, JSON.stringify({ url, token: token.token, pid: process.pid }));
      started = true;
      console.log(
        `Pierkit · ${name}\n  ${url}\n  Test users: ${url}/?as=alice and ${url}/?as=bob\n  Watching for changes. Press Ctrl+C to stop.`,
      );
    });
  } finally {
    rmSync(file, { force: true });
    host.store.db.exec("DELETE FROM tokens");
    await host.close();
  }
}
