import { createContext, type ComponentChildren, type JSX, toChildArray, type VNode } from "preact";
import { useContext, useEffect, useState } from "preact/hooks";
import { matchPath } from "./protocol.js";

const current = () => new URL(window.location.href);
const Location = createContext<URL | null>(null);
const Params = createContext<Record<string, string>>({});

export function navigate(to: string, options: { replace?: boolean } = {}) {
  const target = new URL(to, location.href);
  if (target.origin !== location.origin) throw new Error("Client navigation must use a local URL.");
  history[options.replace ? "replaceState" : "pushState"](null, "", target);
  window.dispatchEvent(new Event("pierkit:navigate"));
}
export const useNavigate = () => navigate;
export const useParams = <T extends Record<string, string> = Record<string, string>>() =>
  useContext(Params) as T;
export const useLocation = () => useContext(Location) ?? current();
export function Router({ children }: { children: ComponentChildren }) {
  const [url, setUrl] = useState(current);
  useEffect(() => {
    const update = () => setUrl(current());
    addEventListener("popstate", update);
    addEventListener("pierkit:navigate", update);
    return () => {
      removeEventListener("popstate", update);
      removeEventListener("pierkit:navigate", update);
    };
  }, []);
  return <Location.Provider value={url}>{children}</Location.Provider>;
}
type RouteProps = { path: string; element: ComponentChildren };
export function Route({ element }: RouteProps) {
  return <>{element}</>;
}
export function Routes({ children }: { children: ComponentChildren }) {
  const { pathname } = useLocation();
  for (const child of toChildArray(children)) {
    if (typeof child !== "object" || child.type !== Route) continue;
    const route = child as VNode<RouteProps>;
    const params = matchPath(route.props.path, pathname);
    if (params) return <Params.Provider value={params}>{route.props.element}</Params.Provider>;
  }
  return null;
}
export function Link({
  to,
  children,
  ...props
}: { to: string } & Omit<JSX.AnchorHTMLAttributes<HTMLAnchorElement>, "href" | "onClick">) {
  return (
    <a
      {...props}
      href={to}
      onClick={(e) => {
        if (
          !e.defaultPrevented &&
          !e.metaKey &&
          !e.ctrlKey &&
          !e.altKey &&
          !e.shiftKey &&
          !e.button &&
          !props.target &&
          !props.download
        ) {
          e.preventDefault();
          navigate(to);
        }
      }}
    >
      {children}
    </a>
  );
}
