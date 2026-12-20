import { readFileSync } from "node:fs";
import { availableParallelism, totalmem } from "node:os";
import { ensure, Problem } from "../runtime/validation.js";
import type { Settings } from "./config.js";

const MiB = 1024 * 1024;
function read(path: string) {
  try {
    return readFileSync(path, "utf8").trim();
  } catch {
    return "";
  }
}

// Docker exposes the container's cgroup at the mount root. Fall back to OS
// limits on other hosts, including the loopback development server.
export function measure(
  file = read,
  ram = totalmem(),
  cpus = availableParallelism(),
  constrained = process.constrainedMemory(),
) {
  const cg = (key: string) => file("/sys/fs/cgroup/" + key);
  const v2 = cg("memory.max");
  const limits = v2 ? [v2, cg("memory.high")] : [cg("memory/memory.limit_in_bytes")];
  const memory = Math.min(ram, ...[constrained, ...limits.map(Number)].filter((n) => n > 0));
  const used = cg(v2 ? "memory.current" : "memory/memory.usage_in_bytes");
  const stats = used && cg(v2 ? "memory.stat" : "memory/memory.stat");
  const inactive = Number(
    stats.match(v2 ? /^inactive_file (\d+)/m : /^total_inactive_file (\d+)/m)?.[1] || 0,
  );
  const available = file("/proc/meminfo").match(/^MemAvailable:\s+(\d+)/m)?.[1];
  const spare = Math.min(
    available ? Number(available) * 1024 : memory,
    memory - Math.max(0, (Number(used) || 0) - inactive),
  );
  const quota = cg("cpu.max");
  const [time, period] = (
    quota ? quota.split(/\s+/) : [cg("cpu/cpu.cfs_quota_us"), cg("cpu/cpu.cfs_period_us")]
  ).map(Number);
  return {
    memoryMiB: Math.floor(memory / MiB),
    freeMiB: Math.max(0, Math.floor(spare / MiB)),
    cpu: time > 0 && period > 0 ? Math.min(cpus, time / period) : cpus,
  };
}

type Limits = Pick<Settings, "maxWarm" | "workerIdleSeconds">;
export function budget(
  { memoryMiB, freeMiB, cpu }: ReturnType<typeof measure>,
  config: Limits,
  wasLow = false,
) {
  // Leave room for the gateway, SQLite, uploads and native memory outside V8.
  const pressure = freeMiB < Math.min(128, memoryMiB / 4) * (wasLow ? 1.25 : 1);
  const limit = pressure
    ? 1
    : Math.max(1, Math.min(config.maxWarm, Math.floor(cpu * 2), Math.floor((memoryMiB - 144) / 160)));
  const autoIdle = memoryMiB <= 384 ? 10 : memoryMiB <= 768 ? 20 : memoryMiB <= 1536 ? 90 : 300;
  return {
    memoryMiB,
    cpu,
    limit,
    pressure,
    idleSeconds: pressure ? 0 : (config.workerIdleSeconds ?? autoIdle),
    heapMiB: memoryMiB <= 384 ? 48 : memoryMiB <= 768 ? 64 : 96,
  };
}

type Slot<T> = { value?: T };
type Waiter<T> = { slug: string; start: (slot: Slot<T>) => void; timer: NodeJS.Timeout };

// The per-app queue is acquired first. Each app has at most one seat in
// this FIFO, even when a single busy app has many requests pending.
export class RuntimePool<T extends { close(): void }> {
  private idle = new Map<string, { value: T; since: number }>();
  private waiting = new Set<Waiter<T>>();
  private active = new Map<string, Slot<T>>();
  private get busy() {
    return this.active.size;
  }
  workers() {
    const result = new Map<string, { state: "busy" | "warm" | "queued"; value?: T }>();
    for (const [slug, entry] of this.idle) result.set(slug, { state: "warm", value: entry.value });
    for (const { slug } of this.waiting)
      result.set(slug, { state: "queued", value: this.idle.get(slug)?.value });
    for (const [slug, slot] of this.active) result.set(slug, { state: "busy", value: slot.value });
    return result;
  }
  private sampled = Date.now();
  private plan: ReturnType<typeof budget>;
  private timer: NodeJS.Timeout;
  constructor(
    private config: Limits,
    private sample = () => measure(),
  ) {
    this.plan = budget(sample(), config);
    this.timer = setInterval(() => {
      if (this.idle.size || this.busy || this.waiting.size) this.refresh();
    }, 2000).unref();
  }
  get status() {
    if (Date.now() - this.sampled >= 1000) this.refresh();
    return { ...this.plan, busy: this.busy, warm: this.idle.size, queued: this.waiting.size };
  }
  evict(slug: string) {
    const entry = this.idle.get(slug);
    this.idle.delete(slug);
    entry?.value.close();
  }
  private trim() {
    const cutoff = Date.now() - this.plan.idleSeconds * 1000;
    for (const [slug, entry] of this.idle) {
      if (this.busy + this.idle.size <= this.plan.limit && entry.since > cutoff) break;
      this.evict(slug);
    }
  }
  refresh() {
    this.sampled = Date.now();
    this.plan = budget(this.sample(), this.config, this.plan.pressure);
    this.trim();
    this.drain();
  }
  private drain() {
    for (const waiter of this.waiting) {
      if (this.busy >= this.plan.limit) break;
      this.waiting.delete(waiter);
      clearTimeout(waiter.timer);
      const value = this.idle.get(waiter.slug)?.value;
      this.idle.delete(waiter.slug);
      const slot = { value };
      this.active.set(waiter.slug, slot);
      this.trim();
      waiter.start(slot);
    }
  }
  async run<R>(slug: string, fn: (slot: Slot<T>, heapMiB: number) => Promise<R>) {
    if (Date.now() - this.sampled >= 1000) this.refresh();
    ensure(this.waiting.size < 64, "Server is busy. Try again shortly.", 503);
    const slot = await new Promise<Slot<T>>((start, reject) => {
      const waiter: Waiter<T> = {
        slug,
        start,
        timer: setTimeout(() => {
          this.waiting.delete(waiter);
          reject(new Problem(503, "Server is busy. Try again shortly."));
        }, 15_000),
      };
      this.waiting.add(waiter);
      this.drain();
    });
    try {
      return await fn(slot, this.plan.heapMiB);
    } finally {
      this.active.delete(slug);
      if (slot.value) this.idle.set(slug, { value: slot.value, since: Date.now() });
      this.trim();
      this.drain();
    }
  }
  // Called only after all app queues drain.
  close() {
    clearInterval(this.timer);
    for (const slug of this.idle.keys()) this.evict(slug);
  }
}

export type RuntimeStatus = RuntimePool<never>["status"];
