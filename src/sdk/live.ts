import type { Identity } from "./protocol.js";

type Release = { version: string; styleBase?: string; identity: Identity };

function swapStyles(version: string) {
  const old = document.querySelector<HTMLLinkElement>('link[rel="stylesheet"][href^="/_pk/style.css?"]');
  if (!old) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const next = old.cloneNode() as HTMLLinkElement;
    next.href = "/_pk/style.css?v=" + encodeURIComponent(version);
    const finish = (ok: boolean) => {
      clearTimeout(timeout);
      next.onload = next.onerror = null;
      (ok ? old : next).remove();
      resolve(ok);
    };
    const timeout = setTimeout(() => finish(false), 15000);
    next.onload = () => finish(true);
    next.onerror = () => finish(false);
    old.after(next);
  });
}

// The event stream is the fast path. Reconcile with the authenticated session
// on wake or a missed heartbeat, without polling healthy, connected tabs.
export function watchRelease(
  initial: Release,
  devIdentity: string,
  session: () => Promise<Release>,
  broadcast: () => void,
) {
  const url = "/_pk/events" + (devIdentity ? "?as=" + encodeURIComponent(devIdentity) : "");
  let version = initial.version;
  let events: EventSource | undefined;
  let watchdog: ReturnType<typeof setTimeout>;
  let retry: ReturnType<typeof setTimeout>;
  let checking = false;
  let queued = false;
  let stopped = false;

  function stop() {
    stopped = true;
    events?.close();
    clearTimeout(watchdog);
    clearTimeout(retry);
  }
  function reload() {
    if (stopped) return;
    stop();
    location.reload();
  }
  async function check() {
    if (stopped) return;
    if (checking) {
      queued = true;
      return;
    }
    checking = true;
    clearTimeout(retry);
    try {
      const current = await session();
      if (stopped) return;
      if (current.identity.userId !== initial.identity.userId) return reload();
      if (current.version === version) return;
      if (!initial.styleBase || initial.styleBase !== current.styleBase) return reload();
      if (!(await swapStyles(current.version))) return reload();
      version = current.version;
    } catch (error) {
      const status = (error as { status?: number }).status;
      if (status === 403 || status === 404 || status === 410) return reload();
      if (!stopped) retry = setTimeout(check, 5000);
    } finally {
      checking = false;
      if (queued) {
        queued = false;
        void check();
      }
    }
  }
  function reconnect() {
    if (stopped) return;
    events?.close();
    void check();
    connect();
  }
  function arm(delay: number) {
    clearTimeout(watchdog);
    watchdog = setTimeout(reconnect, delay);
  }
  function connect() {
    arm(15000);
    if (typeof EventSource === "undefined") return;
    const stream = new EventSource(url);
    events = stream;
    // The gateway sends a heartbeat every 20s. Allow one to go missing.
    const alive = () => arm(45000);
    stream.addEventListener("ping", alive);
    stream.addEventListener("version", (e) => {
      alive();
      if (e.data !== version) void check();
      else broadcast();
    });
    stream.addEventListener("change", broadcast);
    stream.addEventListener("logout", reload);
    stream.onerror = () => {
      // EventSource retries transport errors itself, but stops on HTTP errors.
      if (stream.readyState === EventSource.CLOSED) arm(10000);
    };
  }
  connect();
  window.addEventListener("online", reconnect);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void check();
  });
  window.addEventListener("pagehide", stop);
  window.addEventListener("pageshow", (e) => {
    if (e.persisted) location.reload();
  });
}
