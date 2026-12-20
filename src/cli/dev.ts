import { existsSync, readFileSync, rmSync, watch } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { random } from "../runtime/crypto.js";
import { ensure } from "../runtime/validation.js";
import { settings } from "../host/config.js";
import { Gateway, listen } from "../host/gateway.js";
import { atomic, compile, config, project, readEnv } from "./compiler.js";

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
  const load = async () =>
    host.deployLocal(name, await compile(dir, true), existsSync(envFile) ? readEnv(envFile) : {});
  try {
    await load();
    await listen(host.server, port);
  } catch (error) {
    await host.close();
    throw error;
  }
  const url = "http://127.0.0.1:" + port;
  host.store.db.exec("DELETE FROM tokens");
  const token = host.store.token("dev@example.test", "admin", "Developer", null, 1);
  atomic(file, JSON.stringify({ url, token: token.token, pid: process.pid }));
  console.log(
    `Pierkit · ${name}\n  ${url}\n  Test users: ${url}/?as=alice and ${url}/?as=bob\n  Watching for changes. Press Ctrl+C to stop.`,
  );
  let timer: NodeJS.Timeout | undefined;
  let pending = Promise.resolve();
  const refresh = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      pending = pending.then(async () => {
        try {
          await load();
          console.log("Rebuilt", new Date().toLocaleTimeString());
        } catch (error) {
          console.error("Build failed. Previous version still running.\n" + (error as Error).message);
        }
      });
    }, 120);
  };
  const watchers: ReturnType<typeof watch>[] = [];
  try {
    const folders = ["server", "client", "shared", "public"];
    const syncWatchers = () => {
      while (watchers.length > 1) watchers.pop()!.close();
      for (const path of folders.map((f) => join(dir, f)).filter(existsSync)) {
        watchers.push(watch(path, { recursive: true }, refresh));
      }
    };
    watchers.push(
      watch(dir, (_, file) => {
        if (file && folders.includes(file)) {
          syncWatchers();
          refresh();
        }
        if (file === ".env.server" || file === "pierkit.json") refresh();
      }),
    );
    syncWatchers();
    await new Promise<void>((resolve, reject) => {
      for (const watcher of watchers) watcher.on("error", reject);
      process.once("SIGINT", resolve);
      process.once("SIGTERM", resolve);
    });
  } finally {
    for (const watcher of watchers) watcher.close();
    clearTimeout(timer);
    await pending;
    rmSync(file, { force: true });
    host.store.db.exec("DELETE FROM tokens");
    await host.close();
  }
}
