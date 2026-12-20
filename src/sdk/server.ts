import type {
  Account,
  Identity,
  Page,
  PageOptions,
  Rule,
  Rules,
  StoredFile,
  Value,
} from "./protocol.js";
export type { Account, Identity, Page, PageOptions, StoredFile, Value };

/** Fields carry both a wire format and compile-time information. */
export class Field<T, O extends boolean = false, D extends boolean = false> {
  declare readonly value: T;
  declare readonly flags: [O, D];
  constructor(readonly rule: Rule) {}
  optional() {
    return new Field<T, true, D>({ ...this.rule, optional: true });
  }
  default(value: T) {
    return new Field<T, O, true>({ ...this.rule, fallback: value as Value });
  }
  min(value: number) {
    return new Field<T, O, D>({ ...this.rule, min: value });
  }
  max(value: number) {
    return new Field<T, O, D>({ ...this.rule, max: value });
  }
  int() {
    return new Field<T, O, D>({ ...this.rule, integer: true });
  }
}

export const string = () => new Field<string>({ kind: "string" });
export const number = () => new Field<number>({ kind: "number" });
export const boolean = () => new Field<boolean>({ kind: "boolean" });
export const userId = () => new Field<string>({ kind: "userId" });
export const id = (target: string) => new Field<string>({ kind: "id", target });
export const jsonField = <T extends Value = Value>() => new Field<T>({ kind: "json" });
export const choice = <const T extends readonly [string, ...string[]]>(...choices: T) =>
  new Field<T[number]>({ kind: "string", choices: [...choices] });

type Fields = Record<string, Field<unknown, boolean, boolean>>;
type Keys<F extends Fields, Input extends boolean> = {
  [K in keyof F]: F[K]["flags"] extends [infer O, infer D]
    ? Input extends true
      ? true extends O | D
        ? K
        : never
      : O extends true
        ? D extends true
          ? never
          : K
        : never
    : never;
}[keyof F];
type Shape<F extends Fields, Input extends boolean = false> = {
  [K in Exclude<keyof F, Keys<F, Input>>]: F[K]["value"];
} & { [K in Keys<F, Input>]?: F[K]["value"] };
type Metadata = { id: string; createdAt: string; updatedAt: string };
type Props<F> = (keyof F | keyof Metadata) & string;
type Patch<F extends Fields> = {
  [K in keyof F]?: F[K]["value"] | (F[K]["flags"] extends [true, boolean] ? null : never);
};

function rules(fields: Fields): Rules {
  return Object.fromEntries(Object.entries(fields).map(([name, f]) => [name, f.rule]));
}
class Table<F extends Fields, Index extends string = never> {
  declare readonly row: Shape<F> & Metadata;
  declare readonly indexNames: Index;
  constructor(
    readonly fields: F,
    readonly indexes: Record<string, string[]> = {},
  ) {}
  index<N extends string>(name: N, columns: [Props<F>, ...Props<F>[]]) {
    if (Object.hasOwn(this.indexes, name)) throw new Error(`Duplicate index ${name}`);
    return new Table<F, Index | N>(this.fields, { ...this.indexes, [name]: columns });
  }
  toJSON() {
    return { fields: rules(this.fields), indexes: this.indexes };
  }
}
export const table = <F extends Fields>(fields: F) => new Table(fields);
type Tables = Record<string, Table<Fields, string>>;
export type Row<T extends Table<Fields, string>> = T["row"];

export interface Range<R> {
  eq<K extends keyof R>(key: K, value: R[K] | null): Range<R>;
  gt<K extends keyof R>(key: K, value: R[K]): Range<R>;
  gte<K extends keyof R>(key: K, value: R[K]): Range<R>;
  lt<K extends keyof R>(key: K, value: R[K]): Range<R>;
  lte<K extends keyof R>(key: K, value: R[K]): Range<R>;
}
export interface Selection<R> {
  order(direction: "asc" | "desc"): Selection<R>;
  collect(): Promise<R[]>;
  first(): Promise<R | null>;
  count(): Promise<number>;
  take(limit: number): Promise<R[]>;
  paginate(options: PageOptions): Promise<Page<R>>;
}
interface Reader<T extends Table<Fields, string>> {
  get(id: string): Promise<T["row"] | null>;
  withIndex(
    name: T["indexNames"] | "by_creation",
    range?: (q: Range<T["row"]>) => Range<T["row"]>,
  ): Selection<T["row"]>;
  where(match?: Partial<T["row"]>): Selection<T["row"]>;
}
interface Writer<T extends Table<Fields, string>> {
  insert(data: Shape<T["fields"], true>): Promise<T["row"]>;
  update(id: string, patch: Patch<T["fields"]>): Promise<T["row"]>;
  delete(id: string): Promise<boolean>;
}
export type Auth = {
  userId: string | null;
  email: string | null;
  isSignedIn: boolean;
  isGuest: boolean;
  requireIdentity(): Identity;
  requireSignedIn(): Account;
};
type Log = (...parts: unknown[]) => void;
export type Context<S extends Tables, Write extends boolean = false> = {
  db: { [K in keyof S]: Reader<S[K]> & (Write extends true ? Writer<S[K]> : unknown) };
  auth: Auth;
  env: Readonly<Record<string, string | undefined>>;
  log: { info: Log; warn: Log; error: Log };
  storage: {
    get(key: string): Promise<{ file: StoredFile; bytes: Uint8Array } | null>;
    list(): Promise<StoredFile[]>;
  } & (Write extends true
    ? {
        put(
          name: string,
          data: Uint8Array,
          options?: { type?: string; shared?: boolean },
        ): Promise<StoredFile>;
        delete(key: string): Promise<boolean>;
      }
    : unknown);
};
export type EndpointRequest = Omit<Request, "json"> & {
  path: string;
  params: Record<string, string>;
  query: URLSearchParams;
  json<T = unknown>(): Promise<T>;
};

type MaybePromise<T> = T | Promise<T>;
type Handler<Ctx, F extends Fields, Out> = (ctx: Ctx, args: Shape<F>) => MaybePromise<Out>;
type Procedure<Ctx, F extends Fields, Out> = {
  readonly args: Rules;
  readonly tool?: string;
  readonly handler: Handler<Ctx, F, Out>;
  /** Phantom types are erased when the app is built. */
  readonly input?: Shape<F, true>;
  readonly output?: Out;
};
type Endpoint<S extends Tables> = {
  method: string;
  path: string;
  readOnly: boolean;
  handler: (ctx: Context<S, true>, request: EndpointRequest) => MaybePromise<Response>;
};
type Procedures = Record<string, { args: Rules; handler: Function; tool?: string }>;
export type AppType = { queries: Procedures; mutations: Procedures; actions: Procedures };
type EndpointMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS";

function procedure<Ctx>() {
  return function define<F extends Fields, O>(
    fields: F,
    handler: Handler<Ctx, F, O>,
    options?: { tool?: string },
  ): Procedure<Ctx, F, O> {
    return { args: rules(fields), handler, tool: options?.tool };
  };
}

/** Bind a handler factory to the app's schema. All field names and return values are inferred. */
export function backend<S extends Tables>(schema: S) {
  type Read = Context<S>;
  type Write = Context<S, true>;
  return {
    query: procedure<Read>(),
    mutation: procedure<Write>(),
    action: procedure<Read>(),
    endpoint<
      M extends EndpointMethod,
      R extends boolean = M extends "GET" | "HEAD" | "OPTIONS" ? true : false,
    >(
      route: { method: M; path: string; readOnly?: R },
      handler: (ctx: R extends true ? Read : Write, request: EndpointRequest) => MaybePromise<Response>,
    ): Endpoint<S> {
      return {
        ...route,
        readOnly: route.readOnly ?? ["GET", "HEAD", "OPTIONS"].includes(route.method),
        handler: handler as Endpoint<S>["handler"],
      };
    },
    app<Q extends Procedures = {}, M extends Procedures = {}, A extends Procedures = {}>(spec: {
      name: string;
      storage?: { guestUploads?: boolean };
      auth?: {
        requireSignIn?: boolean;
        onGuestUpgrade?: (ctx: Write, ids: { guestId: string; userId: string }) => MaybePromise<void>;
      };
      queries?: Q;
      mutations?: M;
      actions?: A;
      endpoints?: Record<string, Endpoint<S>>;
    }) {
      return {
        ...spec,
        schema,
        guestUploads: spec.storage?.guestUploads ?? false,
        requireSignIn: spec.auth?.requireSignIn ?? false,
        queries: spec.queries ?? ({} as Q),
        mutations: spec.mutations ?? ({} as M),
        actions: spec.actions ?? ({} as A),
        endpoints: spec.endpoints ?? {},
      };
    },
  };
}

/** Safe to display to the caller. Unexpected errors go only to the app log. */
export class AppError extends Error {
  readonly public = true;
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}
export const json = (value: unknown, init?: ResponseInit) => Response.json(value, init);
export const text = (value: string, init?: ResponseInit) => new Response(value, init);
export const empty = (init?: ResponseInit) => new Response(null, { status: 204, ...init });
export const redirect = (location: string, status = 302) =>
  new Response(null, { status, headers: { location } });
