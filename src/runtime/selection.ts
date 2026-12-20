import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { Filter, Selection, TableSpec } from "../sdk/protocol.js";
import { seal, unseal } from "./crypto.js";
import { ensure, own, Problem, record, validateValue } from "./validation.js";

export type StoredRow = { id: string; createdAt: string; updatedAt: string; data: string; seq: number };
export function readRow(row: StoredRow) {
  return { ...JSON.parse(row.data), id: row.id, createdAt: row.createdAt, updatedAt: row.updatedAt };
}
export function column(key: string, spec: TableSpec): string {
  if (["createdAt", "updatedAt", "id"].includes(key)) return key;
  const field = own(spec.fields, key);
  ensure(field && field.kind !== "json", `Unknown or unsearchable field ${key}.`);
  // Names come from a validated schema and are restricted to ASCII identifiers.
  return `json_extract(data, '$.${key}')`;
}

export function sortColumns(spec: TableSpec, index: string) {
  const fields = index === "by_creation" ? ["createdAt"] : own(spec.indexes, index);
  ensure(fields, `Unknown index ${index}.`);
  return [...fields.map((k) => column(k, spec)), "seq"];
}

function normalizeFilter(spec: TableSpec, field: string, value: Filter[2]) {
  if (value === null) return null;
  if (field === "createdAt" || field === "updatedAt") {
    ensure(
      (typeof value === "number" || typeof value === "string") &&
        Number.isFinite(new Date(value).getTime()),
      `Invalid date for ${field}.`,
    );
    return new Date(value).toISOString();
  }
  if (field === "id") {
    ensure(typeof value === "string", "Invalid row ID.");
    return value;
  }
  const rule = spec.fields[field];
  // Range bounds need not be legal values for an insert, e.g. price > 0.
  validateValue(field, { kind: rule.kind, target: rule.target }, value);
  return typeof value === "boolean" ? +value : value;
}

/** Strict lexicographic continuation, including SQLite's NULL-first ordering. */
function after(columns: string[], values: SQLInputValue[], asc: boolean, args: SQLInputValue[]) {
  ensure(columns.length === values.length, "Invalid cursor.");
  const branches: string[] = [];
  for (let i = 0; i < columns.length; i++) {
    const prefix = columns.slice(0, i).map((c, n) => {
      args.push(values[n]);
      return `${c} IS ?`;
    });
    const col = columns[i];
    if (values[i] === null) prefix.push(asc ? `${col} IS NOT NULL` : "0");
    else {
      args.push(values[i]);
      prefix.push(asc ? `${col} > ?` : `(${col} < ? OR ${col} IS NULL)`);
    }
    branches.push(`(${prefix.join(" AND ")})`);
  }
  return `(${branches.join(" OR ")})`;
}

const comparisons = { eq: "IS", lt: "<", lte: "<=", gt: ">", gte: ">=" };
export function selectRows(
  db: DatabaseSync,
  cursorKey: Buffer,
  name: string,
  spec: TableSpec,
  op: string,
  selection: Selection,
  options: unknown,
) {
  record(selection);
  const { index, filters, order } = selection;
  ensure(typeof index === "string" && (order === "asc" || order === "desc"), "Invalid selection.");
  const columns = sortColumns(spec, index);
  const args: SQLInputValue[] = [];
  const where = [`collection = '${name}'`];
  ensure(Array.isArray(filters) && filters.length <= 16, "Invalid filters.");
  for (const filter of filters) {
    ensure(Array.isArray(filter) && filter.length === 3, "Invalid range.");
    const [key, op, value] = filter;
    ensure(
      typeof key === "string" && typeof op === "string" && Object.hasOwn(comparisons, op),
      "Invalid comparison.",
    );
    where.push(`${column(key, spec)} ${comparisons[op as keyof typeof comparisons]} ?`);
    args.push(normalizeFilter(spec, key, value));
  }
  if (op === "count")
    return db.prepare(`SELECT count(*) n FROM records WHERE ${where.join(" AND ")}`).get(...args)!.n;

  const context = JSON.stringify([name, columns, filters, order]);
  let limit: unknown = op === "first" ? 1 : op === "collect" ? 1000 : options;
  if (op === "paginate") {
    record(options);
    limit = options.limit;
    if (options.cursor != null) {
      ensure(typeof options.cursor === "string" && options.cursor.length < 64 * 1024, "Invalid cursor.");
      try {
        const values = unseal<SQLInputValue[]>(cursorKey, context, options.cursor);
        where.push(after(columns, values, order === "asc", args));
      } catch {
        throw new Problem(400, "Cursor is invalid or belongs to another query.");
      }
    }
  }
  ensure(
    typeof limit === "number" && Number.isInteger(limit) && limit > 0 && limit <= 1000,
    "Limit must be 1–1000.",
  );
  const sort = columns.map((c) => c + " " + order).join(", ");
  const projection = columns.map((c, i) => `${c} AS k${i}`).join(",");
  const stmt = db.prepare(`SELECT *,${projection} FROM records WHERE ${where.join(" AND ")}
    ORDER BY ${sort} LIMIT ?`);
  const items = [];
  let size = 0;
  let cursor: string | null = null;
  let last: SQLInputValue[] = [];
  for (const row of stmt.iterate(...args, limit + 1)) {
    const stored = row as unknown as StoredRow;
    size += Buffer.byteLength(stored.data);
    if (items.length === limit || size > 2 * 1024 * 1024) {
      if (op === "paginate") {
        cursor = seal(cursorKey, context, last);
        ensure(cursor.length < 64 * 1024, "Indexed values are too large for a cursor.");
      } else if ((op !== "take" && op !== "first") || items.length < limit) {
        throw new Problem(413, "Too many records. Use paginate() with a smaller page.");
      }
      break;
    }
    items.push(readRow(stored));
    last = columns.map((_, i) => row[`k${i}`]);
  }
  if (op === "paginate") return { items, cursor, done: cursor === null };
  if (op === "first") return items[0] ?? null;
  return items;
}
