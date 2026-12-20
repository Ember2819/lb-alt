import { useState } from "preact/hooks";
import { createClient, signOut, useAuth } from "pierkit/client";
import type app from "../server/index";
import "./style.css";

const client = createClient<typeof app>();
const stages = ["Open", "In progress", "Done"] as const;
type Stage = (typeof stages)[number];

export function App() {
  const me = useAuth();
  const requests = client.useQuery("latest");
  const submit = client.useMutation("submit");
  const move = client.useMutation("move");
  const remove = client.useMutation("remove");
  const [filter, setFilter] = useState<Stage | "All">("All");
  const [subject, setSubject] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const rows = requests?.filter((r) => filter === "All" || r.stage === filter);
  async function attempt(fn: () => Promise<unknown>) {
    setError("");
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function add() {
    if (pending || !subject.trim()) return;
    setPending(true);
    await attempt(async () => {
      await submit({ subject });
      setSubject((current) => (current === subject ? "" : current));
      setFilter("All");
    });
    setPending(false);
  }
  return (
    <>
      <header>
        <div>
          <span class="brand" aria-hidden="true">
            <svg viewBox="0 0 24 24">
              <path d="M3 14 7 5h10l4 9v5H3zM3 14h5l2 2h4l2-2h5" />
            </svg>
          </span>
          <strong>Requests</strong>
          <span class="email">{me.email}</span>
          <button class="quiet" onClick={signOut}>
            Sign out
          </button>
        </div>
      </header>
      <main>
        <h1>Team inbox</h1>
        <p>Collect requests and track their progress together.</p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
        >
          <input
            aria-label="New request"
            maxLength={120}
            placeholder="What needs attention?"
            value={subject}
            onInput={(e) => setSubject(e.currentTarget.value)}
          />
          <button disabled={pending || !subject.trim()}>+ Add request</button>
        </form>
        {error && <p role="alert">{error}</p>}
        <nav aria-label="Filter requests">
          {(["All", ...stages] as const).map((s) => (
            <button key={s} aria-pressed={s === filter} onClick={() => setFilter(s)}>
              {s}
              <small>{requests?.filter((r) => s === "All" || r.stage === s).length}</small>
            </button>
          ))}
        </nav>
        <section aria-live="polite">
          {rows?.length === 0 && (
            <aside>
              <b>{filter === "All" ? "Your inbox is clear" : "No requests here"}</b>
              <p>
                {filter === "All"
                  ? "Add the first request above."
                  : "Try a different status or add a request."}
              </p>
            </aside>
          )}
          {rows?.map((row) => (
            <article key={row.id}>
              <div>
                <strong>{row.subject}</strong>
                <p>
                  {row.authorLabel} ·{" "}
                  {new Date(row.createdAt).toLocaleDateString(undefined, {
                    month: "short",
                    day: "numeric",
                  })}
                </p>
              </div>
              <select
                data-stage={row.stage}
                aria-label={`Status of ${row.subject}`}
                value={row.stage}
                onChange={(e) => {
                  const input = e.currentTarget,
                    stage = input.value as Stage;
                  void attempt(async () => {
                    try {
                      await move({ id: row.id, stage });
                    } catch (e) {
                      input.value = row.stage;
                      throw e;
                    }
                  });
                }}
              >
                {stages.map((stage) => (
                  <option key={stage}>{stage}</option>
                ))}
              </select>
              {row.author === me.userId ? (
                <button
                  class="remove"
                  title="Delete request"
                  aria-label={`Delete ${row.subject}`}
                  onClick={() => {
                    if (confirm("Delete this request?")) void attempt(() => remove({ id: row.id }));
                  }}
                >
                  ×
                </button>
              ) : (
                <span class="remove" />
              )}
            </article>
          ))}
        </section>
        {(requests?.length ?? 0) >= 100 && <p>Showing the last 100 requests.</p>}
      </main>
    </>
  );
}
