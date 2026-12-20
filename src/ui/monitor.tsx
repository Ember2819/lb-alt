import { useEffect, useState } from "preact/hooks";
import { Activity, Box, Cpu, Database, Pause, Play, Search, Waves } from "lucide-preact";
import type { Snapshot } from "../host/monitor.js";
import { AppMark, Busy, Empty, ErrorBox, Link, Title, api } from "./common.js";

const size = (n: number | null) =>
  n === null
    ? "—"
    : n >= 2 ** 30
      ? (n / 2 ** 30).toFixed(2) + " GiB"
      : n >= 2 ** 20
        ? (n / 2 ** 20).toFixed(1) + " MiB"
        : n
          ? Math.ceil(n / 1024) + " KiB"
          : "0 B";
const count = (n: number) => n.toLocaleString();
const dayName = (dt: string) =>
  new Date(dt + "T00:00Z").toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });

function ActivityChart({ days }: { days: { date: string; calls: number; failures: number }[] }) {
  const [selected, pick] = useState<string>();
  const focus = days.find((x) => x.date === selected);
  const max = Math.max(1, ...days.map((d) => d.calls));
  const total = focus?.calls ?? days.reduce((n, d) => n + d.calls, 0);
  const failures = focus?.failures ?? days.reduce((n, d) => n + d.failures, 0);
  return (
    <section class="mo-chart">
      <h2>
        <Activity />
        Backend activity
      </h2>
      <div class="mo-value">
        <b>{count(total)}</b> calls · {count(failures)} failed
      </div>
      <div class="mo-bars" onMouseLeave={() => pick(undefined)}>
        {days.map((d) => (
          <button
            key={d.date}
            type="button"
            aria-label={
              dayName(d.date) + ", " + count(d.calls) + " calls, " + count(d.failures) + " failed"
            }
            aria-pressed={selected === d.date}
            onMouseEnter={() => pick(d.date)}
            onFocus={() => pick(d.date)}
            onBlur={() => pick(undefined)}
            onClick={() => pick(d.date)}
          >
            <i style={{ height: Math.max(2, (100 * d.calls) / max) + "%" }}>
              <i style={{ height: (d.calls ? (100 * d.failures) / d.calls : 0) + "%" }} />
            </i>
          </button>
        ))}
      </div>
      <div class="mo-axis">
        <span>{dayName(days[0].date)}</span>
        <strong>{focus ? dayName(focus.date) + " UTC" : days.length + " days · UTC"}</strong>
        <span>Today</span>
      </div>
    </section>
  );
}

export function Monitoring({ cycle }: { cycle: number }) {
  const [snapshot, set] = useState<Snapshot>();
  const [error, fail] = useState("");
  const [paused, pause] = useState(false);
  const [period, range] = useState(7);
  const [text, search] = useState("");
  const [sort, order] = useState<"calls" | "failures" | "cpu" | "rss" | "disk" | "slug">("calls");
  const [filter, show] = useState("all");
  useEffect(() => {
    let live = true;
    let loading = false;
    const reload = async () => {
      if (document.hidden || loading) return;
      loading = true;
      try {
        const data = await api<Snapshot>("monitor");
        if (live) {
          set(data);
          fail("");
        }
      } catch (e) {
        if (live) fail((e as Error).message);
      } finally {
        loading = false;
      }
    };
    void reload();
    const timer = paused ? undefined : setInterval(reload, 5000);
    if (!paused) document.addEventListener("visibilitychange", reload);
    return () => {
      live = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", reload);
    };
  }, [cycle, paused]);
  if (!snapshot) return error ? <ErrorBox error={error} /> : <Busy />;
  const { resources, apps, at, gatewayRss } = snapshot;
  const days = Array.from({ length: period }, (_, i) => ({
    date: new Date(at - (period - i - 1) * 86400000).toISOString().slice(0, 10),
    calls: 0,
    failures: 0,
  }));
  const byDay = new Map(days.map((d) => [d.date, d]));
  const all = apps.map((row) => {
    let calls = 0,
      failures = 0;
    for (const d of row.daily) {
      const bucket = byDay.get(d.day);
      if (!bucket) continue;
      bucket.calls += d.requests;
      bucket.failures += d.failures;
      calls += d.requests;
      failures += d.failures;
    }
    return { ...row, calls, failures, disk: row.database === null ? null : row.database + row.releases };
  });
  const rows = all
    .filter(
      (a) =>
        (a.title + " " + a.slug).toLowerCase().includes(text.trim().toLowerCase()) &&
        (filter === "all" ||
          (filter === "running"
            ? a.state === "warm" || a.state === "busy"
            : filter === "errors"
              ? a.failures > 0
              : a.state === filter)),
    )
    .sort(
      (a, b) =>
        (sort === "slug" ? 0 : (b[sort] ?? -1) - (a[sort] ?? -1)) || a.slug.localeCompare(b.slug),
    );
  const disk = all.reduce((sum, a) => sum + (a.disk ?? 0), 0);
  return (
    <>
      <Title
        heading="Monitoring"
        description={
          "Updated " +
          new Date(at).toLocaleTimeString() +
          " · " +
          (paused ? "Live updates paused" : "Refreshes every 5 seconds")
        }
      >
        <button onClick={() => pause(!paused)}>
          {paused ? <Play /> : <Pause />}
          {paused ? "Resume" : "Pause"}
        </button>
      </Title>
      <ErrorBox error={error} />
      <div class="mo">
        <div class="mo-summary">
          <ActivityChart days={days} />
          {resources && (
            <section class="mo-capacity">
              <h2>
                <Cpu /> Worker capacity
              </h2>
              <div class="mo-value">
                <b>{resources.busy + resources.warm}</b> of {resources.limit} in use
              </div>
              <div class="mo-slots" aria-hidden="true">
                {Array.from({ length: Math.max(resources.limit, resources.busy) }, (_, i) => (
                  <i
                    key={i}
                    class={
                      i < resources.busy ? "busy" : i < resources.busy + resources.warm ? "warm" : ""
                    }
                  />
                ))}
              </div>
              <div class="mo-tags">
                <span>{resources.busy} busy</span>
                <span>{resources.warm} warm</span>
                <span>{resources.queued} waiting</span>
              </div>
              <div class="mo-budget">
                <span>
                  {resources.cpu} CPU · {resources.memoryMiB} MiB budget
                </span>
                <span>Gateway {size(gatewayRss ?? null)}</span>
              </div>
            </section>
          )}
        </div>
        {resources?.pressure && (
          <p class="notice">
            <Waves />
            Memory is low. Pierkit is releasing idle workers.
          </p>
        )}
        <div class="mo-sub">
          <h2>Application usage</h2>
          <span>
            <Database size={16} />
            {size(disk)} on disk · {apps.length} apps
          </span>
        </div>
        <div class="mo-filters">
          <label class="search">
            <Search />
            <input
              type="search"
              aria-label="Search apps"
              placeholder="Search apps"
              value={text}
              onInput={(e) => search(e.currentTarget.value)}
            />
          </label>
          <select aria-label="Filter apps" value={filter} onChange={(e) => show(e.currentTarget.value)}>
            <option value="all">All states</option>
            <option value="running">Running</option>
            <option value="queued">Waiting</option>
            <option value="sleeping">Sleeping</option>
            <option value="archived">Archived</option>
            <option value="terminated">Terminated</option>
            <option value="errors">With failures</option>
          </select>
          <select
            aria-label="Sort usage"
            value={sort}
            onChange={(e) => order(e.currentTarget.value as typeof sort)}
          >
            <option value="calls">Most calls</option>
            <option value="rss">Most RAM</option>
            <option value="cpu">Highest CPU</option>
            <option value="disk">Most disk</option>
            <option value="failures">Most failures</option>
            <option value="slug">Name A–Z</option>
          </select>
          <select
            aria-label="Time range"
            value={period}
            onChange={(e) => range(Number(e.currentTarget.value))}
          >
            <option value={7}>7 days</option>
            <option value={30}>30 days</option>
          </select>
        </div>
        <div class="panel mo-table">
          {rows.length ? (
            <>
              <div class="mo-line mo-head" aria-hidden="true">
                <span>Application</span>
                <span>Worker</span>
                <span>CPU</span>
                <span>RAM</span>
                <span>Disk</span>
                <span>Calls</span>
                <span>Failed</span>
              </div>
              {rows.map((a) => (
                <div class="mo-line" key={a.id}>
                  <Link class="app-name" href={"/apps/" + a.slug}>
                    <AppMark name={a.slug} />
                    <span>
                      <b>{a.title}</b>
                      <small>{a.slug}</small>
                    </span>
                  </Link>
                  <span class={"mo-state " + a.state}>{a.state}</span>
                  <span>
                    <small>CPU</small>
                    {a.cpu === null ? "—" : a.cpu + "%"}
                  </span>
                  <span>
                    <small>RAM</small>
                    {size(a.rss)}
                  </span>
                  <span title={"Database " + size(a.database) + " · Versions " + size(a.releases)}>
                    <small>Disk</small>
                    {size(a.disk)}
                  </span>
                  <span>
                    <small>Calls</small>
                    {count(a.calls)}
                  </span>
                  <span class={a.failures ? "mo-failed" : ""}>
                    <small>Failed</small>
                    {count(a.failures)}
                  </span>
                </div>
              ))}
            </>
          ) : (
            <Empty
              icon={Box}
              title={apps.length ? "No matching apps" : "No applications yet"}
              description={
                apps.length
                  ? "Change the filters to see other apps."
                  : "Deploy an app to track its resource use here."
              }
            />
          )}
        </div>
        <p class="mo-foot">
          CPU is sampled per worker as a percentage of one core. RAM includes shared pages. Disk includes
          SQLite, uploads, the write-ahead log and retained bundles. A dash means a sample is
          unavailable. Calls and failures cover the selected days.
        </p>
      </div>
    </>
  );
}
