import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Engine } from "../runtime/engine.js";
import type { Apps } from "./apps.js";
import type { Principal } from "./store.js";

const read = (path: string) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
};
let ticks: number | undefined;
function cpuSeconds(pid: number) {
  // Linux stat fields 14 and 15 include user and system time across threads.
  // The command in parentheses can itself contain spaces and parentheses.
  const stat = read("/proc/" + pid + "/stat");
  if (!stat) return null;
  if (ticks === undefined) {
    try {
      ticks = Number(
        execFileSync("/usr/bin/getconf", ["CLK_TCK"], {
          timeout: 500,
          stdio: ["ignore", "pipe", "ignore"],
        }),
      );
    } catch {
      ticks = 0;
    }
  }
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  const seconds = (Number(fields[11]) + Number(fields[12])) / ticks;
  return Number.isFinite(seconds) ? seconds : null;
}
type Sample = { at: number; started: number; seconds: number; cpu: number | null };
type Daily = { day: string; requests: number; writes: number; failures: number };
function disk(path: string) {
  try {
    const db = statSync(path, { throwIfNoEntry: false });
    if (!db) return null;
    return db.size + (statSync(path + "-wal", { throwIfNoEntry: false })?.size ?? 0);
  } catch {
    return null;
  }
}

export class Monitor {
  private samples = new WeakMap<Engine, Sample>();
  private sample(engine?: Engine) {
    const proc = engine?.processInfo;
    if (!engine || !proc) return { rss: 0, cpu: 0 };
    const { pid, started } = proc;
    const memory = read("/proc/" + pid + "/status").match(/^VmRSS:\s+(\d+)/m);
    const rss = memory ? Number(memory[1]) * 1024 : null;
    const at = performance.now();
    const prev = this.samples.get(engine);
    const last = prev?.started === started ? prev : { at: started, seconds: 0, cpu: null };
    if (at - last.at < 500) return { rss, cpu: last.cpu };
    const seconds = cpuSeconds(pid);
    if (seconds === null) return { rss, cpu: null };
    const cpu = Math.max(0, Math.round(((seconds - last.seconds) * 1_000_000) / (at - last.at)) / 10);
    this.samples.set(engine, { at, started, seconds, cpu });
    return { rss, cpu };
  }
  snapshot(apps: Apps, actor: Principal, ref: string | null) {
    const { store } = apps;
    const visible = ref ? [apps.get(actor, ref)] : apps.list(actor);
    const resources = actor.role === "admin" ? apps.resources : undefined;
    const workers = apps.workers();
    const now = Date.now();
    const since = new Date(now - 29 * 86400000).toISOString().slice(0, 10);
    // Read counters from the control DB and file metadata only. No app
    // database, sandbox or user code is opened by a monitoring request.
    const usage = store.db.prepare(
      "SELECT day,requests,writes,failures FROM usage WHERE app=? AND day>=? ORDER BY day",
    );
    const sizes = store.db.prepare("SELECT sum(bytes) AS bytes FROM releases WHERE app=?");
    const rows = visible.map(({ id, slug, title, status }) => {
      const worker = workers.get(slug);
      return {
        id,
        slug,
        title,
        status,
        state: worker?.state ?? (status === "active" ? ("sleeping" as const) : status),
        ...this.sample(worker?.value),
        database: disk(join(store.dir, "apps", id + ".sqlite")),
        releases: Number(sizes.get(id)?.bytes ?? 0),
        daily: usage.all(id, since) as Daily[],
      };
    });
    return {
      at: now,
      resources,
      gatewayRss: resources ? process.memoryUsage.rss() : undefined,
      apps: rows,
    };
  }
}
export type Snapshot = ReturnType<Monitor["snapshot"]>;
