import { Component, render, type ComponentChildren, type ComponentType } from "preact";
import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { AppType } from "./server.js";
import type { Group, Identity, Page, StoredFile } from "./protocol.js";
export * from "./router.js";
export type { Page, Identity, StoredFile };

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
  }
}
type Tool = { name: string; group: Group; description: string; inputSchema: Record<string, unknown> };
type Session = { identity: Identity; tools: Tool[]; dev: boolean };
type AuthState = {
  userId: string | null;
  email: string | null;
  isSignedIn: boolean;
  isGuest: boolean;
  isLoading: boolean;
  error?: string;
};
let auth: AuthState = { userId: null, email: null, isSignedIn: false, isGuest: false, isLoading: true };
const listeners = new Set<() => void>();
const subscriptions = new Set<() => void>();
let devIdentity = "";
let appVersion = "";

function broadcast() {
  for (const refresh of subscriptions) refresh();
}
function updateAuth(state: AuthState) {
  auth = state;
  for (const fn of listeners) fn();
}
export function useAuth() {
  const [state, set] = useState(auth);
  useEffect(() => {
    const fn = () => set(auth);
    listeners.add(fn);
    fn();
    return () => {
      listeners.delete(fn);
    };
  }, []);
  return state;
}
export const canAccessApp = () => !!auth.userId && !auth.error && !auth.isLoading;
export const getIdentity = () => auth;
export function signIn() {
  location.assign(
    "/_pk/login?return=" + encodeURIComponent(location.pathname + location.search + location.hash),
  );
}
export function signInWithGoogle() {
  location.assign("/_pk/google?return=" + encodeURIComponent(location.pathname + location.search));
}
export function SignInWithGoogle() {
  return (
    <button type="button" onClick={signInWithGoogle}>
      Sign in with Google
    </button>
  );
}
export async function signOut() {
  await send("/_pk/logout", { method: "POST" });
  location.replace("/");
}
export const retryAuth = () => location.reload();

async function send<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  headers.set("X-Pierkit", "1");
  if (devIdentity) headers.set("X-Pierkit-Dev", devIdentity);
  const res = await fetch(path, { ...init, headers, credentials: "same-origin", redirect: "error" });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && data?.code === "login_required") signIn();
    throw new ApiError(data?.error || "Request failed", res.status, data?.code || "request_failed");
  }
  return data as T;
}
function call<T>(group: Group, name: string, args: unknown = {}): Promise<T> {
  return send<{ value: T }>(`/_pk/${group}/${encodeURIComponent(name)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(args),
  }).then((r) => {
    if (group === "mutations") broadcast();
    return r.value;
  });
}
function tools(entries: Tool[]) {
  type Registrar = { registerTool: (tool: object) => void };
  const model = (navigator as Navigator & { modelContext?: Registrar }).modelContext;
  if (!model?.registerTool) return;
  for (const { group, name, description, inputSchema } of entries) {
    try {
      model.registerTool({
        name: group + "_" + name,
        description,
        inputSchema,
        annotations: { readOnlyHint: group === "queries" },
        execute: async (args: unknown) => ({
          content: [{ type: "text", text: JSON.stringify(await call(group, name, args)) }],
        }),
      });
    } catch (e) {
      console.warn("Could not register tool", name, e);
    }
  }
}
export const storage = {
  async upload(file: Blob, options: { name?: string; shared?: boolean } = {}) {
    const params = new URLSearchParams({
      name: options.name || (file as File).name || "file",
      visibility: options.shared ? "shared" : "private",
    });
    const item = await send<StoredFile>("/_pk/files?" + params, { method: "POST", body: file });
    broadcast();
    return item;
  },
  url: (key: string) => "/_pk/files/" + encodeURIComponent(key),
  list: (offset = 0) => send<StoredFile[]>("/_pk/files?offset=" + offset),
  async delete(key: string) {
    await send("/_pk/files/" + encodeURIComponent(key), { method: "DELETE" });
    broadcast();
  },
};

type Input<P> = P extends { input?: infer I } ? NonNullable<I> : never;
type Output<P> = P extends { output?: infer O } ? Awaited<O> : never;
type Args<P> = {} extends Input<P> ? [args?: Input<P>] : [args: Input<P>];
type Names<T> = keyof T & string;
type QueryResult<T> = {
  data: T | undefined;
  error: Error | null;
  refresh: () => void;
  loading: boolean;
};
type PageItem<T> = T extends Page<infer I> ? I : never;

function subscribe<T>(name: string, args: unknown): QueryResult<T> {
  const key = JSON.stringify([name, args ?? {}]);
  const [state, set] = useState<{ key: string; data?: T; error?: Error }>({ key: "" });
  const refresh = useRef<() => void>(() => {});
  useEffect(() => {
    let active = true,
      busy = false,
      queued = false;
    const request = async () => {
      if (busy) {
        queued = true;
        return;
      }
      busy = true;
      try {
        const data = await call<T>("queries", name, args);
        if (active) set({ key, data });
      } catch (error) {
        if (active) set({ key, error: error as Error });
      } finally {
        busy = false;
        if (active && queued) {
          queued = false;
          void request();
        }
      }
    };
    refresh.current = request;
    subscriptions.add(request);
    void request();
    return () => {
      active = false;
      subscriptions.delete(request);
    };
  }, [key]);
  const ready = state.key === key;
  return {
    data: ready ? state.data : undefined,
    error: ready ? state.error || null : null,
    refresh: () => refresh.current(),
    loading: !ready,
  };
}

/** Handler names, arguments and results come directly from import type app from "../server". */
export function createClient<App extends AppType>() {
  type Q = App["queries"];
  type M = App["mutations"];
  type A = App["actions"];
  const api = {
    storage,
    query<N extends Names<Q>>(name: N, ...args: Args<Q[N]>) {
      return call<Output<Q[N]>>("queries", name, args[0]);
    },
    mutate<N extends Names<M>>(name: N, ...args: Args<M[N]>) {
      return call<Output<M[N]>>("mutations", name, args[0]);
    },
    action<N extends Names<A>>(name: N, ...args: Args<A[N]>) {
      return call<Output<A[N]>>("actions", name, args[0]);
    },
    useQueryState<N extends Names<Q>>(name: N, ...args: Args<Q[N]>) {
      return subscribe<Output<Q[N]>>(name, args[0]);
    },
    useQuery<N extends Names<Q>>(name: N, ...args: Args<Q[N]>) {
      const result = subscribe<Output<Q[N]>>(name, args[0]);
      if (result.error) throw result.error;
      return result.data;
    },
    useMutation<N extends Names<M>>(name: N) {
      return useCallback((...args: Args<M[N]>) => api.mutate(name, ...args), [name]);
    },
    useAction<N extends Names<A>>(name: N) {
      return useCallback((...args: Args<A[N]>) => api.action(name, ...args), [name]);
    },
    usePaginatedQuery<N extends Names<Q>>(
      name: N,
      args: Omit<Input<Q[N]>, "limit" | "cursor">,
      options: { limit?: number } = {},
    ) {
      type Item = PageItem<Output<Q[N]>>;
      const key = JSON.stringify([name, args, options.limit]);
      const [count, setCount] = useState({ key, pages: 1 });
      const pages = count.key === key ? count.pages : 1;
      const [value, set] = useState<{
        key: string;
        items: Item[];
        done: boolean;
        pages: number;
        error?: Error;
      }>();
      useEffect(() => {
        let generation = 0;
        const refresh = async () => {
          const id = ++generation;
          let cursor: string | null = null;
          const items: Item[] = [];
          try {
            for (let i = 0; i < pages; i++) {
              const res: Page<Item> = await call("queries", name, {
                ...args,
                limit: options.limit ?? 25,
                cursor: cursor ?? undefined,
              });
              if (id !== generation) return;
              items.push(...res.items);
              cursor = res.cursor;
              if (!cursor) break;
            }
            set({ key, items, done: !cursor, pages });
          } catch (error) {
            if (id === generation) set({ key, items, done: true, pages, error: error as Error });
          }
        };
        subscriptions.add(refresh);
        void refresh();
        return () => {
          generation++;
          subscriptions.delete(refresh);
        };
      }, [key, pages]);
      if (value?.key === key && value.error) throw value.error;
      return {
        items: value?.key === key ? value.items : undefined,
        done: value?.key === key && value.done,
        loading: value?.key !== key || value.pages !== pages,
        loadMore: () => setCount({ key, pages: pages + 1 }),
      };
    },
  };
  return api;
}

/** A local projection while a write is pending. Reverts automatically when the write settles. */
export function useOptimistic<T>(value: T) {
  const [pending, set] = useState<Array<(state: T) => T>>([]);
  const projected = useMemo(() => pending.reduce((state, fn) => fn(state), value), [value, pending]);
  async function run<U>(project: (state: T) => T, write: () => Promise<U>) {
    const step = (state: T) => project(state);
    set((list) => [...list, step]);
    try {
      return await write();
    } finally {
      set((list) => list.filter((fn) => fn !== step));
    }
  }
  return [projected, run] as const;
}
export class ErrorBoundary extends Component<
  { children: ComponentChildren; fallback?: (error: Error) => ComponentChildren },
  { error?: Error }
> {
  override state: { error?: Error } = {};
  override componentDidCatch(error: Error) {
    this.setState({ error });
  }
  override render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      this.props.fallback?.(error) ?? (
        <main role="alert">
          <h1>Something went wrong</h1>
          <p>{error.message}</p>
          <button onClick={retryAuth}>Try again</button>
        </main>
      )
    );
  }
}

/** Internal bootstrap used by the compiler. */
export async function start(App: ComponentType, dev = false) {
  const root = document.getElementById("app")!;
  try {
    if (dev) {
      const as = new URL(location.href).searchParams.get("as");
      if (as !== null) sessionStorage.setItem("pierkit:as", as);
      devIdentity = sessionStorage.getItem("pierkit:as") || "";
    }
    const session = await send<Session & { version: string }>("/_pk/session");
    appVersion = session.version;
    updateAuth({ ...session.identity, isLoading: false });
    tools(session.tools);
    const events = new EventSource(
      "/_pk/events" + (devIdentity ? "?as=" + encodeURIComponent(devIdentity) : ""),
    );
    events.addEventListener("version", (e) => {
      if (e.data !== appVersion) location.reload();
      else broadcast();
    });
    events.addEventListener("change", broadcast);
    events.addEventListener("logout", retryAuth);
    window.addEventListener("pageshow", (e) => {
      if (e.persisted) location.reload();
    });
    render(
      <ErrorBoundary>
        <App />
      </ErrorBoundary>,
      root,
    );
  } catch (error) {
    root.textContent = (error as Error).message;
    const retry = document.createElement("button");
    retry.textContent = "Retry";
    retry.onclick = retryAuth;
    root.append(retry);
  }
}
