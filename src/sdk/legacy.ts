import { loadedRelease, watchRelease, type Release } from "./live.js";

const current = loadedRelease();

// Format 1 SDKs subscribe after opening a session. Give just that subscription
// the current release watcher, leaving other streams and window.EventSource alone.
// The old query hooks still receive their normal invalidation events.
export function events(url: string | URL, options?: EventSourceInit) {
  const target = new URL(url, location.href);
  if (target.origin !== location.origin || target.pathname !== "/_pk/events")
    return new EventSource(url, options);

  const as = target.searchParams.get("as") ?? "";
  const session = async (): Promise<Release> => {
    const response = await fetch("/_pk/session", {
      headers: { "X-Pierkit": "1", ...(as ? { "X-Pierkit-Dev": as } : {}) },
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw Object.assign(new Error("Session unavailable"), { status: response.status });
    return response.json();
  };

  let stopped = false;
  let stop: (() => void) | undefined;
  const stream = Object.assign(new EventTarget(), {
    close() {
      stopped = true;
      stop?.();
    },
  });
  const connect = async () => {
    if (stopped) return;
    try {
      const initial = await session();
      if (stopped) return;
      if (!current(initial)) return location.reload();
      stop = watchRelease(
        initial,
        as,
        session,
        () => stream.dispatchEvent(new Event("change")),
        () => stream.dispatchEvent(new Event("ping")),
      );
    } catch (error) {
      if (stopped) return;
      const status = (error as { status?: number }).status;
      if (status && status >= 400 && status < 500 && status !== 429) return location.reload();
      setTimeout(connect, 5000);
    }
  };
  void connect();
  return stream;
}
