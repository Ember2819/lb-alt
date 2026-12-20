import type { ComponentChildren as Child, JSX } from "preact";
import { useEffect, useId, useRef, useState } from "preact/hooks";
import { signIn, signOut, storage, useAuth, type StoredFile } from "./client.js";

type Children = { children?: Child };
export type Tone = "surface" | "primary" | "mint" | "peach" | "lemon" | "iris";
export type Mode = "auto" | "light" | "dark";
type IconName =
  | "add"
  | "overview"
  | "board"
  | "calendar"
  | "table"
  | "folder"
  | "left"
  | "right"
  | "close"
  | "upload"
  | "check"
  | "logout"
  | "sun"
  | "moon"
  | "spark"
  | "remove"
  | "search";
const paths: Record<IconName, string> = {
  add: "M5 12h14M12 5v14",
  overview: "M3 3h7v9H3zM14 3h7v5h-7zM3 16h7v5H3zM14 12h7v9h-7z",
  board: "M3 4h18v16H3zM9 4v11M15 4v7",
  calendar: "M3 5h18v16H3zM7 3v4M17 3v4M3 10h18M7 14h2M13 14h3M7 17h2",
  table: "M3 4h18v16H3zM3 9h18M3 14h18M10 9v11",
  folder: "M2 6q0-2 2-2h6l2 3h8q2 0 2 2v9q0 2-2 2H4q-2 0-2-2zM3 10h18",
  left: "m15 6-6 6 6 6",
  right: "m9 6 6 6-6 6",
  close: "m6 6 12 12M18 6 6 18",
  upload: "M12 16V3m-5 5 5-5 5 5M4 16v4h16v-4",
  check: "m4 12 5 5L20 6",
  logout: "M10 4H4v16h6M9 12h12m-5-5 5 5-5 5",
  sun: "M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1",
  moon: "M20 15A9 9 0 0 1 9 3a9 9 0 1 0 11 12Z",
  spark: "M12 2q0 10 10 10-10 0-10 10 0-10-10-10Q12 12 12 2Z",
  remove: "M3 6h18M6 6l1 15h10l1-15M10 10v7m4-7v7M9 6V3h6v3",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6",
};
export function Icon({ name, size = 21 }: { name: IconName; size?: number }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.9"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
export function Theme({
  mode = "auto",
  accent = "iris",
  children,
}: Children & { mode?: Mode; accent?: "iris" | "pine" | "berry" }) {
  return (
    <div class="pk-theme" data-mode={mode} data-accent={accent}>
      {children}
    </div>
  );
}
export function Dashboard({
  title,
  description,
  sidebar,
  actions,
  children,
  mode,
  accent,
}: Children & {
  title: Child;
  description?: Child;
  sidebar?: Child;
  actions?: Child;
  mode?: Mode;
  accent?: "iris" | "pine" | "berry";
}) {
  return (
    <Theme mode={mode} accent={accent}>
      <div class={"pk-shell" + (sidebar ? " pk-has-nav" : "")}>
        {sidebar}
        <main class="pk-main">
          <div class="pk-heading">
            <div>
              <h1>{title}</h1>
              {description && <p>{description}</p>}
            </div>
            {actions && <div class="pk-row">{actions}</div>}
          </div>
          {children}
        </main>
      </div>
    </Theme>
  );
}
export type Option<K extends string = string> = { value: K; label: string; icon?: Child };
type Selection<K extends string> = {
  value: K;
  items: readonly Option<K>[];
  onChange: (next: K) => void;
};
export function Sidebar<K extends string>({
  brand,
  items,
  value,
  onChange,
  footer,
}: Selection<K> & { brand: Child; footer?: Child }) {
  return (
    <aside class="pk-sidebar">
      <div class="pk-brand">{brand}</div>
      <nav aria-label="Main">
        {items.map((item) => (
          <button
            key={item.value}
            type="button"
            aria-current={value === item.value ? "page" : undefined}
            onClick={() => onChange(item.value)}
          >
            {item.icon}
            {item.label}
          </button>
        ))}
      </nav>
      {footer && <div class="pk-side-end">{footer}</div>}
    </aside>
  );
}
export function Row({ children }: Children) {
  return <div class="pk-row">{children}</div>;
}
export function Grid({ min = 230, children }: Children & { min?: number }) {
  return (
    <div class="pk-grid" style={{ "--pk-min": min + "px" }}>
      {children}
    </div>
  );
}
export function Card({
  tone = "surface",
  title,
  actions,
  children,
}: Children & { tone?: Tone; title?: Child; actions?: Child }) {
  return (
    <section class="pk-card" data-tone={tone}>
      {(title || actions) && (
        <div class="pk-between">
          <h2>{title}</h2>
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}
export function Metric({
  label,
  value,
  hint,
  icon,
  tone = "iris",
}: {
  label: string;
  value: Child;
  hint?: Child;
  icon?: Child;
  tone?: Tone;
}) {
  return (
    <div class="pk-stat" data-tone={tone}>
      <div class="pk-between">
        {label}
        {icon && <span class="pk-flower">{icon}</span>}
      </div>
      <strong>{value}</strong>
      {hint && <small>{hint}</small>}
    </div>
  );
}
export function Badge({ children, tone = "mint" }: Children & { tone?: Tone }) {
  return (
    <span class="pk-badge" data-tone={tone}>
      {children}
    </span>
  );
}
export function Button({
  variant = "filled",
  children,
  class: cls = "",
  ...props
}: JSX.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "filled" | "tonal" | "outline" | "text" | "danger";
}) {
  return (
    <button type="button" {...props} class={"pk-button " + cls} data-variant={variant}>
      {children}
    </button>
  );
}
export function Segmented<K extends string>({
  label,
  items,
  value,
  onChange,
}: Selection<K> & { label: string }) {
  return (
    <div role="group" aria-label={label} class="pk-segments">
      {items.map((i) => (
        <button
          type="button"
          key={i.value}
          aria-pressed={value === i.value}
          onClick={() => onChange(i.value)}
        >
          {i.icon}
          {i.label}
        </button>
      ))}
    </div>
  );
}
export function Form({ children, onSubmit, ...props }: JSX.FormHTMLAttributes<HTMLFormElement>) {
  return (
    <form
      {...props}
      class="pk-form"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit?.(event);
      }}
    >
      {children}
    </form>
  );
}
type Field = { label: string; error?: string; hint?: string };
function FieldShell({ label, error, hint, children }: Field & Children) {
  return (
    <label class="pk-field">
      <span>{label}</span>
      {children}
      {error ? <small role="alert">{error}</small> : hint ? <small>{hint}</small> : null}
    </label>
  );
}
export function TextField({
  label,
  hint,
  error,
  ...props
}: Field & JSX.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <FieldShell label={label} hint={hint} error={error}>
      <input aria-label={label} {...props} aria-invalid={!!error} />
    </FieldShell>
  );
}
export function Select({
  label,
  hint,
  error,
  children,
  ...props
}: Field & JSX.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <FieldShell label={label} hint={hint} error={error}>
      <select aria-label={label} {...props} aria-invalid={!!error}>
        {children}
      </select>
    </FieldShell>
  );
}
export function Dialog({
  open,
  title,
  children,
  onClose,
}: Children & { open: boolean; title: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const el = dialog.current!;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);
  return (
    <dialog
      class="pk-dialog"
      ref={dialog}
      aria-labelledby={id}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div class="pk-between">
        <h2 id={id}>{title}</h2>
        <Button variant="text" aria-label="Close" onClick={onClose}>
          <Icon name="close" />
        </Button>
      </div>
      {open && children}
    </dialog>
  );
}
export function Account() {
  const auth = useAuth();
  const [error, fail] = useState("");
  return (
    <div class="pk-account">
      {auth.email && <span title={auth.email}>{auth.email}</span>}
      {auth.isSignedIn ? (
        <Button variant="tonal" onClick={() => signOut().catch((e) => fail(e.message))}>
          <Icon name="logout" />
          Sign out
        </Button>
      ) : (
        <Button onClick={signIn}>Sign in</Button>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
/** A sign-in affordance for guest-capable apps. Authorize data on the server. */
export function SignInScreen({
  title = "Sign in to continue",
  description,
  icon,
}: {
  title?: string;
  description?: Child;
  icon?: Child;
}) {
  const { isLoading, error } = useAuth();
  return (
    <div class="pk-signin">
      <Card>
        <div class="pk-empty">
          <span class="pk-flower">{icon ?? <Icon name="spark" />}</span>
          <h2>{title}</h2>
          {description && <p>{description}</p>}
          {error && <p role="alert">{error}</p>}
          <Button disabled={isLoading} onClick={signIn}>
            Continue to sign in <Icon name="right" />
          </Button>
        </div>
      </Card>
    </div>
  );
}
export function EmptyState({ title, children }: Children & { title: string }) {
  return (
    <div class="pk-empty">
      <Icon name="spark" size={32} />
      <strong>{title}</strong>
      {children}
    </div>
  );
}

export type Column<T> = {
  label: string;
  value: (row: T) => string | number;
  render?: (row: T) => Child;
};
export function DataTable<T>({
  rows,
  columns,
  rowKey,
  pageSize = 10,
  label = "Records",
  searchable = true,
}: {
  rows: readonly T[];
  columns: readonly Column<T>[];
  rowKey: (row: T) => string;
  pageSize?: number;
  label?: string;
  searchable?: boolean;
}) {
  const [query, filter] = useState("");
  const [sort, setSort] = useState({ index: -1, dir: 1 });
  const [page, setPage] = useState(0);
  const list = rows.filter(
    (r) => !query || columns.some((c) => String(c.value(r)).toLowerCase().includes(query.toLowerCase())),
  );
  const col = columns[sort.index];
  if (col)
    list.sort((a, b) => {
      const x = col.value(a),
        y = col.value(b);
      return (
        sort.dir *
        (typeof x === "number" && typeof y === "number"
          ? x - y
          : String(x).localeCompare(String(y), undefined, { numeric: true }))
      );
    });
  const limit = Math.max(1, Math.floor(pageSize));
  const pages = Math.max(1, Math.ceil(list.length / limit));
  const current = Math.min(page, pages - 1);
  return (
    <div class="pk-data">
      {searchable && (
        <label class="pk-search">
          <Icon name="search" />
          <input
            aria-label={"Search " + label}
            type="search"
            value={query}
            onInput={(e) => {
              filter(e.currentTarget.value);
              setPage(0);
            }}
            placeholder={"Search " + label.toLowerCase()}
          />
        </label>
      )}
      <div class="pk-sort">
        <select
          aria-label={"Sort " + label}
          value={sort.index + ":" + sort.dir}
          onChange={(e) => {
            const [index, dir] = e.currentTarget.value.split(":").map(Number);
            setSort({ index, dir });
            setPage(0);
          }}
        >
          <option value="-1:1">Original order</option>
          {columns.map((c, i) => (
            <optgroup label={c.label} key={i}>
              <option value={i + ":1"}>{c.label} · Ascending</option>
              <option value={i + ":-1"}>{c.label} · Descending</option>
            </optgroup>
          ))}
        </select>
      </div>
      <div class="pk-scroll" tabIndex={0} role="region" aria-label={label}>
        <table>
          <thead>
            <tr>
              {columns.map((c, i) => (
                <th
                  key={i}
                  scope="col"
                  aria-sort={i === sort.index ? (sort.dir === 1 ? "ascending" : "descending") : "none"}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setPage(0);
                      setSort({ index: i, dir: i === sort.index ? -sort.dir : 1 });
                    }}
                  >
                    {c.label} {i === sort.index ? (sort.dir === 1 ? "↑" : "↓") : "↕"}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {list.slice(current * limit, (current + 1) * limit).map((r) => (
              <tr key={rowKey(r)}>
                {columns.map((c, i) => (
                  <td key={i}>
                    <span class="pk-key">{c.label}</span>
                    <div>{c.render ? c.render(r) : c.value(r)}</div>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!list.length ? (
        <EmptyState title="No matching records" />
      ) : (
        <div class="pk-between">
          <small aria-live="polite">
            {list.length} records · Page {current + 1} of {pages}
          </small>
          {pages > 1 && (
            <Row>
              <Button
                variant="tonal"
                disabled={!current}
                aria-label="Previous page"
                onClick={() => setPage(current - 1)}
              >
                <Icon name="left" />
              </Button>
              <Button
                variant="tonal"
                disabled={current + 1 === pages}
                aria-label="Next page"
                onClick={() => setPage(current + 1)}
              >
                <Icon name="right" />
              </Button>
            </Row>
          )}
        </div>
      )}
    </div>
  );
}

export type Datum = { label: string; value: number; tone?: Tone };
export function Chart({
  data,
  label,
  onSelect,
}: {
  data: readonly Datum[];
  label: string;
  onSelect?: (item: Datum) => void;
}) {
  const max = Math.max(1, ...data.map((d) => d.value));
  return (
    <div class="pk-chart" role="group" aria-label={label}>
      {data.map((d, i) => {
        const content = (
          <>
            <strong>{d.value.toLocaleString()}</strong>
            <span class="pk-track">
              <i
                data-tone={d.tone ?? "primary"}
                style={{ height: Math.max(0, (d.value / max) * 100) + "%" }}
              />
            </span>
            <span>{d.label}</span>
          </>
        );
        return onSelect ? (
          <button type="button" key={i} onClick={() => onSelect(d)}>
            {content}
          </button>
        ) : (
          <div key={i}>{content}</div>
        );
      })}
    </div>
  );
}

export function Kanban<T, K extends string>({
  columns,
  items,
  stage,
  render,
  rowKey,
  onMove,
}: {
  columns: readonly { value: K; label: string; tone?: Tone }[];
  items: readonly T[];
  stage: (item: T) => K;
  render: (item: T) => Child;
  rowKey: (item: T) => string;
  onMove: (item: T, to: K) => void;
}) {
  return (
    <div class="pk-board">
      {columns.map((c) => {
        const pile = items.filter((item) => stage(item) === c.value);
        return (
          <section
            key={c.value}
            data-tone={c.tone ?? "iris"}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const key = e.dataTransfer?.getData("application/x-pierkit-item");
              const item = items.find((x) => key === rowKey(x));
              if (item && stage(item) !== c.value) onMove(item, c.value);
            }}
          >
            <div class="pk-between">
              <h3>{c.label}</h3>
              <b>{pile.length}</b>
            </div>
            {pile.map((item) => (
              <article
                key={rowKey(item)}
                draggable
                onDragStart={(e) => e.dataTransfer?.setData("application/x-pierkit-item", rowKey(item))}
              >
                {render(item)}
                <select
                  aria-label="Move card"
                  value={c.value}
                  onChange={(e) => {
                    const to = e.currentTarget.value as K;
                    e.currentTarget.value = c.value;
                    onMove(item, to);
                  }}
                >
                  {columns.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </article>
            ))}
            {!pile.length && <small>Nothing here yet</small>}
          </section>
        );
      })}
    </div>
  );
}

const iso = (date: Date) =>
  [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
export function Calendar({
  value,
  onChange,
  counts = {},
}: {
  value: string;
  onChange: (day: string) => void;
  counts?: Record<string, number>;
}) {
  const [month, set] = useState(() => value.slice(0, 7) || iso(new Date()).slice(0, 7));
  useEffect(() => {
    if (value) set(value.slice(0, 7));
  }, [value]);
  const start = new Date(month + "-01T12:00:00");
  const shift = (n: number) =>
    set(iso(new Date(start.getFullYear(), start.getMonth() + n, 1)).slice(0, 7));
  const length = new Date(start.getFullYear(), start.getMonth() + 1, 0).getDate();
  return (
    <div class="pk-calendar">
      <div class="pk-between">
        <Button variant="text" aria-label="Previous month" onClick={() => shift(-1)}>
          <Icon name="left" />
        </Button>
        <strong aria-live="polite">
          {start.toLocaleDateString(undefined, { month: "long", year: "numeric" })}
        </strong>
        <Button variant="text" aria-label="Next month" onClick={() => shift(1)}>
          <Icon name="right" />
        </Button>
      </div>
      <div>
        {["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map((s) => (
          <small key={s}>{s}</small>
        ))}
        {Array.from({ length }, (_, i) => {
          const date = month + "-" + String(i + 1).padStart(2, "0");
          return (
            <button
              key={date}
              type="button"
              style={i ? {} : { gridColumnStart: start.getDay() + 1 }}
              aria-label={date + (counts[date] ? ", " + counts[date] + " items" : "")}
              aria-pressed={date === value}
              onClick={() => onChange(date)}
            >
              {i + 1}
              {!!counts[date] && <i />}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function FileManager({ shared = false }: { shared?: boolean }) {
  const user = useAuth();
  const input = useRef<HTMLInputElement>(null);
  const [files, set] = useState<StoredFile[]>();
  const [offset, page] = useState(0);
  const [revision, refresh] = useState(0);
  const [busy, start] = useState(false);
  const [error, fail] = useState("");
  const [removing, remove] = useState<StoredFile>();
  useEffect(() => {
    let active = true;
    storage.list(offset).then(
      (f) => {
        if (active) set(f);
      },
      (e) => {
        if (active) fail(e.message);
      },
    );
    return () => {
      active = false;
    };
  }, [offset, revision]);
  async function run(action: () => Promise<unknown>) {
    start(true);
    fail("");
    try {
      await action();
      page(0);
      refresh((v) => v + 1);
      remove(undefined);
    } catch (e) {
      fail((e as Error).message);
    } finally {
      start(false);
    }
  }
  return (
    <div class="pk-files">
      <div class="pk-between">
        <small>
          {shared ? "New files are shared with this app." : "New files are private to your account."}
        </small>
        <input
          hidden
          ref={input}
          type="file"
          onChange={(e) => {
            const f = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            if (f) void run(() => storage.upload(f, { shared }));
          }}
        />
        <Button disabled={busy} onClick={() => input.current?.click()}>
          <Icon name="upload" />
          Upload file
        </Button>
      </div>
      {error && !removing && <p role="alert">{error}</p>}
      {files?.map((file) => (
        <div key={file.key} class="pk-between">
          <a href={file.url} download={file.name}>
            {file.name}
          </a>
          <small>
            {file.visibility} · {Math.ceil(file.size / 1024)} KiB
          </small>
          {file.owner === user.userId && (
            <Button variant="text" aria-label={"Delete " + file.name} onClick={() => remove(file)}>
              <Icon name="remove" />
            </Button>
          )}
        </div>
      ))}
      {files && !files.length && <EmptyState title={offset ? "No more files" : "No files yet"} />}
      <Row>
        {offset > 0 && (
          <Button variant="tonal" onClick={() => page(offset - 100)}>
            Previous
          </Button>
        )}
        {files?.length === 100 && (
          <Button variant="tonal" onClick={() => page(offset + 100)}>
            Next
          </Button>
        )}
      </Row>
      <Dialog open={!!removing} title="Delete file?" onClose={() => remove(undefined)}>
        <p>{removing?.name}</p>
        {error && <p role="alert">{error}</p>}
        <Button
          variant="danger"
          disabled={busy}
          onClick={() => removing && void run(() => storage.delete(removing.key))}
        >
          Delete permanently
        </Button>
      </Dialog>
    </div>
  );
}
