import type { RuntimeStatus } from "../host/resources.js";
import type { ComponentChildren, JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { Check, Copy, X, AlertCircle } from "lucide-preact";
import type { HostedApp, Who } from "../cli/remote.js";
import type { Manifest } from "../sdk/protocol.js";
export type { HostedApp };
export type ServerInfo = Who & {
  emailProvider: string;
  network: boolean;
  maxApps: number;
  resources?: RuntimeStatus;
  history: number;
  databaseMiB: number;
  tls: string;
  google: boolean;
  customDomains: boolean;
};
export type Deployment = { id: string; author: string; created: number; bytes: number };
export type Alias = {
  host: string;
  status: string;
  records: { type: string; name: string; value: string }[];
};
export type Details = HostedApp & {
  manifest: Manifest;
  stats: { rows: number; files: number; fileBytes: number; databaseBytes: number };
  history: Deployment[];
  env: string[];
  domains: Alias[];
  source: string | null;
  usage: { day: string; requests: number; writes: number; failures: number }[];
  tables: { name: string; count: number }[];
};
export type Icon = typeof X;
export const endpoint = "/_pk/manage/";
export async function request<T>(
  path: string,
  data?: unknown,
  method = data === undefined ? "GET" : "POST",
): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: { "X-Pierkit": "1", "Content-Type": "application/json" },
    body: data === undefined ? undefined : JSON.stringify(data),
    redirect: "error",
  });
  const value = await res.json();
  if (!res.ok) {
    if (res.status === 401 && value.code === "login_required") location.reload();
    throw new Error(value.error || "Request failed.");
  }
  return value;
}
export const api = <T,>(path: string, data?: unknown, method?: string) =>
  request<T>(endpoint + path, data, method);
export const go = (path: string) => {
  history.pushState(null, "", path);
  window.dispatchEvent(new Event("popstate"));
  window.scrollTo(0, 0);
};
export function Link({
  href,
  children,
  ...props
}: JSX.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  return (
    <a
      {...props}
      href={href}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button) return;
        e.preventDefault();
        go(href);
      }}
    >
      {children}
    </a>
  );
}
export function Brand() {
  return (
    <div class="brand">
      <img src="/_pk/ui/icon.svg" alt="" width={30} height={30} />
      Pierkit
    </div>
  );
}
export function Busy() {
  return (
    <div class="busy" role="status" aria-label="Loading">
      <span class="loader" aria-hidden="true" />
    </div>
  );
}
export function ErrorBox({ error }: { error?: string }) {
  return error ? (
    <div role="alert" class="error">
      <AlertCircle size={16} />
      {error}
    </div>
  ) : null;
}
export function CopyButton({
  text,
  title = "Copy",
  label = false,
}: {
  text: string;
  title?: string;
  label?: boolean;
}) {
  const [copied, set] = useState(false);
  return (
    <button
      class={"ghost copy" + (label ? "" : " icon")}
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          set(true);
          setTimeout(() => set(false), 1600);
        } catch {
          prompt("Copy this value", text);
        }
      }}
      aria-label={copied ? "Copied" : title}
      title={copied ? "Copied" : title}
    >
      {copied ? <Check /> : <Copy />}
      {label && (copied ? "Copied" : title)}
    </button>
  );
}
export function Snippet({ children }: { children: string }) {
  return (
    <div class="snippet">
      <pre>{children}</pre>
      <CopyButton text={children} />
    </div>
  );
}
export function Modal({
  title,
  children,
  close,
}: {
  title: string;
  children: ComponentChildren;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <div class="modal-title">
        <h2>{title}</h2>
        <button type="button" class="icon ghost" onClick={close} aria-label="Close">
          <X />
        </button>
      </div>
      <div class="modal-body">{children}</div>
    </dialog>
  );
}
export function Empty({
  icon: Icon,
  title,
  description,
  children,
}: {
  icon: Icon;
  title: string;
  description: string;
  children?: ComponentChildren;
}) {
  return (
    <div class="empty">
      <div class="line-icon">
        <Icon size={23} />
      </div>
      <h3>{title}</h3>
      <p>{description}</p>
      {children}
    </div>
  );
}
export function useLoad<T>(path: string, cycle = 0): { data?: T; error?: string } {
  const [result, set] = useState<{ path: string; data?: T; error?: string }>();
  useEffect(() => {
    let alive = true;
    api<T>(path).then(
      (data) => {
        if (alive) set({ path, data });
      },
      (error) => {
        if (alive) set({ path, error: error.message });
      },
    );
    return () => {
      alive = false;
    };
  }, [path, cycle]);
  return result?.path === path ? result : {};
}
export function useTask() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const run = async (fn: () => Promise<unknown>, message?: string) => {
    if (pending) return;
    setError("");
    setSuccess("");
    setPending(true);
    try {
      await fn();
      if (message) setSuccess(message);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPending(false);
    }
  };
  return {
    run,
    pending,
    error,
    success,
    feedback: (
      <>
        <ErrorBox error={error} />
        {success && (
          <div class="success" role="status">
            <Check size={16} />
            {success}
          </div>
        )}
      </>
    ),
  };
}
export function Title({
  heading,
  description,
  children,
}: {
  heading: string;
  description?: string;
  children?: ComponentChildren;
}) {
  return (
    <div class="page-title">
      <div>
        <h1>{heading}</h1>
        {description && <p>{description}</p>}
      </div>
      {children}
    </div>
  );
}
export function bytes(n: number) {
  return n >= 1024 * 1024
    ? (n / 1024 / 1024).toFixed(1) + " MB"
    : n >= 1024
      ? Math.ceil(n / 1024) + " KB"
      : n + " B";
}
export function date(value: number) {
  return new Date(value).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}
export function Status({ value }: { value: string }) {
  return (
    <span class={"status " + value}>
      <i />
      {value === "active"
        ? "Live"
        : value === "pending_dns"
          ? "Pending DNS"
          : value[0].toUpperCase() + value.slice(1)}
    </span>
  );
}
export function AppMark({ name }: { name: string }) {
  const hue = [...name].reduce((s, c) => s * 7 + c.charCodeAt(0), 13) % 6;
  return (
    <span aria-hidden="true" class={"app-mark m" + hue}>
      {name.slice(0, 2).toUpperCase()}
    </span>
  );
}
