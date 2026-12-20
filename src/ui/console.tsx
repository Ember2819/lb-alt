import { render } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import {
  Activity as ActivityIcon,
  BookOpen,
  ChartNoAxesCombined,
  ChevronRight,
  Component,
  KeyRound,
  LayoutGrid,
  LogOut,
  Menu,
  RefreshCw,
  Server as ServerIcon,
  X,
} from "lucide-preact";
import { Actor, Catalog, Guide, NewApp } from "./catalog.js";
import { Activity, Server, Tokens } from "./operator.js";
import { Monitoring } from "./monitor.js";
import { Application } from "./application.js";
import {
  Brand,
  Busy,
  ErrorBox,
  Link,
  request,
  useLoad,
  type HostedApp,
  type ServerInfo,
} from "./common.js";
const links = [
  { path: "/", title: "Applications", icon: LayoutGrid },
  { path: "/monitor", title: "Monitoring", icon: ChartNoAxesCombined },
  { path: "/tokens", title: "Agent tokens", icon: KeyRound },
  { path: "/activity", title: "Activity", icon: ActivityIcon },
  { path: "/server", title: "Server settings", icon: ServerIcon },
  { path: "/guide", title: "Quick start", icon: BookOpen },
];
function Console() {
  const [path, setPath] = useState(location.pathname);
  const [mobile, showMenu] = useState(false);
  const [create, setCreate] = useState(false);
  const [cycle, setCycle] = useState(0);
  const [spinning, spin] = useState(false);
  const { data: server, error } = useLoad<ServerInfo>("me", cycle * 2 + Number(path === "/server"));
  const { data: apps, error: appsError } = useLoad<HostedApp[]>("apps", cycle);
  const refresh = () => {
    setCycle((v) => v + 1);
    spin(true);
    setTimeout(() => spin(false), 500);
  };
  const [, resource, slug, tab] = path.split("/");
  const current = links.find((l) => l.path === path) || links[0];
  const detail = resource === "apps" && slug;
  const opener = useRef<HTMLButtonElement>(null);
  const closer = useRef<HTMLButtonElement>(null);
  const opened = useRef(false);
  useEffect(() => {
    const change = () => {
      setPath(location.pathname);
      showMenu(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") showMenu(false);
    };
    window.addEventListener("popstate", change);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("popstate", change);
      window.removeEventListener("keydown", key);
    };
  }, []);
  useEffect(() => {
    document.title = (detail || current.title) + " · Pierkit";
  }, [path]);
  useEffect(() => {
    if (mobile) {
      opened.current = true;
      const frame = requestAnimationFrame(() => closer.current?.focus());
      return () => cancelAnimationFrame(frame);
    } else if (opened.current) {
      opened.current = false;
      if (
        document.activeElement === document.body ||
        !document.activeElement?.closest(".sidebar.visible")
      )
        opener.current?.focus({ preventScroll: true });
    }
  }, [mobile]);
  if (error || appsError)
    return (
      <main class="fallback">
        <ErrorBox error={error || appsError} />
        <button onClick={refresh}>Retry</button>
      </main>
    );
  if (!server || !apps) return <Busy />;
  const state = { apps, cycle, refresh };
  const count = apps.filter((a) => a.status === "active").length;
  return (
    <div class="workspace">
      <a
        class="skip"
        href="#content"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById("content")?.focus();
        }}
      >
        Skip to content
      </a>
      {mobile && <button class="overlay" onClick={() => showMenu(false)} aria-label="Close menu" />}
      <aside class={"sidebar" + (mobile ? " visible" : "")}>
        <div class="sidebar-top">
          <Link href="/">
            <Brand />
          </Link>
          <button
            ref={closer}
            class="icon ghost mobile"
            onClick={() => showMenu(false)}
            aria-label="Close navigation"
          >
            <X />
          </button>
        </div>
        <div class="host-card">
          <span class="host-logo">
            <Component />
          </span>
          <span>
            <b title={server.domain}>{server.domain}</b>
            <small>
              <i />
              Connected
            </small>
          </span>
        </div>
        <nav aria-label="Workspace">
          {links.map((l, i) => (
            <div key={l.path}>
              {(i === 0 || l.path === "/server") && (
                <div class="nav-label">{i === 0 ? "Workspace" : "Configuration"}</div>
              )}
              <Link
                href={l.path}
                class={current === l ? "selected" : ""}
                aria-current={current === l && !detail ? "page" : undefined}
              >
                <l.icon />
                {l.title}
                {i === 0 && <span class="badge">{count}</span>}
              </Link>
            </div>
          ))}
        </nav>
        <div class="sidebar-bottom">
          <Actor server={server} />
          <button
            class="icon ghost"
            title="Sign out"
            aria-label="Sign out"
            onClick={async () => {
              await request("/_pk/logout", {});
              location.replace("/");
            }}
          >
            <LogOut />
          </button>
        </div>
      </aside>
      <div class="main" inert={mobile || undefined}>
        <header class="bar">
          <button
            ref={opener}
            class="icon ghost mobile"
            onClick={() => showMenu(true)}
            aria-label="Open navigation"
            aria-expanded={mobile}
          >
            <Menu />
          </button>
          <div class="crumbs">
            <current.icon />
            <Link href={current.path}>{current.title}</Link>
            {detail && (
              <>
                <ChevronRight />
                <span>{slug}</span>
              </>
            )}
          </div>
          <button
            class={"icon ghost refresh" + (spinning ? " spinning" : "")}
            onClick={refresh}
            title="Refresh"
            aria-label="Refresh"
          >
            <RefreshCw />
          </button>
        </header>
        <main class="content" id="content" tabIndex={-1}>
          {detail ? (
            <Application {...state} slug={slug} tab={tab} customDomains={server.customDomains} />
          ) : resource === "monitor" ? (
            <Monitoring cycle={cycle} />
          ) : resource === "tokens" ? (
            <Tokens {...state} />
          ) : resource === "activity" ? (
            <Activity cycle={cycle} />
          ) : resource === "server" ? (
            <Server server={server} />
          ) : resource === "guide" ? (
            <Guide />
          ) : (
            <Catalog apps={apps} create={() => setCreate(true)} />
          )}
        </main>
      </div>
      {create && <NewApp server={server} close={() => setCreate(false)} onCreate={refresh} />}
    </div>
  );
}
render(<Console />, document.getElementById("app")!);
