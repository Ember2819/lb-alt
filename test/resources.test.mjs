import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { budget, measure, RuntimePool } from "../dist/host/resources.js";
import { fixture } from "./fixture.mjs";

const MiB = 1024 ** 2;
const defaults = { maxWarm: 8 };
const large = { memoryMiB: 4096, freeMiB: 3072, cpu: 8 };

test("worker budgets respect CPU, cgroups, memory pressure and operator ceilings", () => {
  const signals = {
    "memory.max": String(640 * MiB),
    "memory.high": "max",
    "memory.current": String(610 * MiB),
    "memory.stat": "anon 1000\ninactive_file " + 200 * MiB,
    "cpu.max": "50000 100000",
    "/proc/meminfo": "MemAvailable:  262144 kB\n",
  };
  const sample = () => measure((p) => signals[p.replace("/sys/fs/cgroup/", "")] || "", 2048 * MiB, 4, 0);
  const half = sample();
  assert.deepEqual(half, { memoryMiB: 640, freeMiB: 230, cpu: 0.5 });
  assert.equal(budget(half, defaults).limit, 1);
  signals["cpu.max"] = "max 100000";
  signals["memory.high"] = String(512 * MiB);
  assert.equal(sample().memoryMiB, 512);
  assert.equal(sample().cpu, 4);
  assert.equal(budget(sample(), defaults).pressure, true);
  assert.equal(budget({ ...large, freeMiB: 140 }, defaults, true).pressure, true);
  assert.equal(budget(large, defaults, true).limit, 8);
  assert.equal(budget(large, { maxWarm: 3 }).limit, 3);
  assert.equal(budget({ ...large, memoryMiB: 256 }, defaults).heapMiB, 48);
  assert.deepEqual(
    measure(() => "", 1024 * MiB, 1, 0),
    { memoryMiB: 1024, freeMiB: 1024, cpu: 1 },
  );
  assert.equal(budget({ ...large, cpu: 1 }, defaults).limit, 2);
});

test("idle eviction uses least recent use and pressure never interrupts an active call", async (t) => {
  let sample = large;
  const pool = new RuntimePool({ maxWarm: 2 }, () => sample);
  t.after(() => pool.close());
  const closed = [];
  const invoke = (slug, gate) =>
    pool.run(slug, async (slot) => {
      slot.value ??= { close: () => closed.push(slug) };
      await gate;
    });
  for (const slug of ["a", "b", "a", "c"]) await invoke(slug);
  assert.deepEqual(closed, ["b"]);
  const gate = Promise.withResolvers();
  const live = invoke("a", gate.promise);
  sample = { ...large, freeMiB: 10 };
  pool.refresh();
  assert.equal(pool.status.limit, 1);
  assert.deepEqual(closed, ["b", "c"]);
  const next = invoke("d");
  assert.equal(pool.status.queued, 1);
  gate.resolve();
  await Promise.all([live, next]);
  assert.deepEqual(closed, ["b", "c", "a", "d"]);
  assert.equal(pool.status.warm, 0);
  sample = large;
  pool.refresh();
  assert.equal(pool.status.limit, 2);
});

test("one slot serves waiting apps in order and releases capacity on error", async (t) => {
  const pool = new RuntimePool({ maxWarm: 1 }, () => large);
  t.after(() => pool.close());
  let order = [];
  const results = await Promise.allSettled(
    ["a", "b", "c"].map((name) =>
      pool.run(name, async () => {
        order.push(name);
        if (name === "b") throw Error("failed");
        return name;
      }),
    ),
  );
  assert.deepEqual(order, ["a", "b", "c"]);
  assert.equal(results[1].status, "rejected");
  assert.equal(pool.status.busy, 0);
  assert.equal(pool.status.queued, 0);
});

test("sleeping apps keep data and sessions, static requests bypass contention and queued work rechecks access", async (t) => {
  const h = await fixture(t, { maxWarm: 1, workerIdleSeconds: 0 });
  const pub = { mode: "public", allow: [] };
  await h.starter("first", "todo", pub);
  const second = await h.starter("second", "todo", pub);
  const host = "second.apps.test";
  const { cookie } = await h.call(host, "/_pk/session");
  const { apps, store } = h.gateway;
  assert.equal(apps.resources.warm, 0);
  const rpc = (key, data = {}) => h.call(host, "/_pk/" + key, { data, cookie });
  assert.equal((await rpc("mutations/add", { title: "persist" })).status, 200);
  assert.equal(apps.resources.warm, 0);
  assert.equal((await rpc("queries/tasks")).body.value[0].title, "persist");
  const gate = Promise.withResolvers();
  const entered = Promise.withResolvers();
  const busy = apps.use(store.app("first"), async () => {
    entered.resolve();
    await gate.promise;
  });
  await entered.promise;
  try {
    const waiting = rpc("queries/tasks");
    for (let i = 0; i < 100 && !apps.resources.queued; i++) await delay(5);
    assert.equal(apps.resources.queued, 1);
    for (const path of [
      "/",
      "/_pk/client.js?v=" + second.version,
      "/_pk/style.css?v=" + second.version,
      "/favicon.svg",
      "/_pk/session",
    ]) {
      assert.equal((await h.call(host, path, { cookie })).status, 200);
    }
    const status = (await h.manage("me")).body.resources;
    assert.equal(status.busy, 1);
    assert.equal(status.queued, 1);
    assert.equal((await h.call(host, "/_pk/logout", { data: {}, cookie })).status, 200);
    gate.resolve();
    assert.equal((await waiting).status, 401);
  } finally {
    gate.resolve();
    await busy;
  }
  assert.equal(apps.resources.warm, 0);
});
