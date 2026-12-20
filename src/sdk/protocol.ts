/** JSON-only boundary between trusted services and an application. */
export type Value = string | number | boolean | null | Value[] | { [k: string]: Value };
export type Rule = {
  kind: "string" | "boolean" | "number" | "userId" | "id" | "json";
  optional?: boolean;
  fallback?: Value;
  min?: number;
  max?: number;
  integer?: boolean;
  choices?: string[];
  target?: string;
};
export type Rules = Record<string, Rule>;
export type TableSpec = { fields: Rules; indexes: Record<string, string[]> };
export type Schema = Record<string, TableSpec>;
export type Group = "queries" | "mutations" | "actions";
export type Operation = { args: Rules; tool?: string };
export type Route = { method: string; path: string; readOnly: boolean };
export type Manifest = {
  name: string;
  requireSignIn: boolean;
  guestUploads: boolean;
  schema: Schema;
  endpoints: Record<string, Route>;
  queries: Record<string, Operation>;
  mutations: Record<string, Operation>;
  actions: Record<string, Operation>;
};
export type Identity = { userId: string; email: string | null; isGuest: boolean; isSignedIn: boolean };
export type Account = Identity & { email: string; isSignedIn: true; isGuest: false };
export type Filter = [string, "eq" | "gt" | "gte" | "lt" | "lte", string | number | boolean | null];
export type Selection = { index: string; filters: Filter[]; order: "asc" | "desc" };
export type PageOptions = { limit: number; cursor?: string | null };
export type Page<T> = { items: T[]; cursor: string | null; done: boolean };
export type StoredFile = {
  key: string;
  name: string;
  size: number;
  type: string;
  owner: string;
  visibility: "private" | "shared";
  createdAt: string;
  url: string;
};
export type WireResponse = { status: number; headers: [string, string][]; body: string };
export type WireRequest = {
  method: string;
  url: string;
  headers: [string, string][];
  params: Record<string, string>;
  body: string;
};
export type Invocation = {
  group: Group | "endpoints" | "upgrade";
  name: string;
  args?: unknown;
  request?: WireRequest;
  identity: Identity | null;
  env: Record<string, string>;
  guestId?: string;
};
export type Message =
  | { type: "load"; code: string }
  | { type: "run"; call: Invocation }
  | { type: "reply"; id: number; value?: unknown; error?: string };
export type WorkerMessage =
  | { type: "call"; id: number; op: string; data: unknown }
  | { type: "log"; level: "info" | "warn" | "error"; message: string }
  | { type: "result"; value?: unknown; error?: string; status?: number };

export function matchPath(template: string, path: string): Record<string, string> | null {
  const params: Record<string, string> = Object.create(null);
  const parts = path.split("/").slice(1);
  const pattern = template === "*" ? ["*"] : template.split("/").slice(1);
  try {
    for (const [i, key] of pattern.entries()) {
      if (key === "*") {
        params["*"] = decodeURIComponent(parts.slice(i).join("/"));
        return params;
      }
      if (i >= parts.length) return null;
      if (key.startsWith(":")) {
        if (!parts[i]) return null;
        params[key.slice(1)] = decodeURIComponent(parts[i]);
      } else if (key !== decodeURIComponent(parts[i])) return null;
    }
  } catch {
    return null;
  }
  return parts.length === pattern.length ? params : null;
}
