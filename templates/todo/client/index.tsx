import { useState } from "preact/hooks";
import { createClient, signIn, signOut, useAuth } from "pierkit/client";
import type app from "../server/index";

const client = createClient<typeof app>();
export function App() {
  const me = useAuth();
  const tasks = client.useQuery("tasks");
  const add = client.useMutation("add");
  const toggle = client.useMutation("toggle");
  const remove = client.useMutation("remove");
  const [title, setTitle] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function run(fn: () => Promise<unknown>) {
    setError("");
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <div class="min-h-screen bg-stone-50 text-stone-900 px-5 py-12">
      <main class="mx-auto max-w-xl">
        <header class="flex gap-3 justify-between items-center text-sm text-stone-600 mb-12">
          <span class="truncate">{me.email || "Guest list"}</span>
          <button class="shrink-0 cursor-pointer underline" onClick={me.isGuest ? signIn : signOut}>
            {me.isGuest ? "Sign in to save" : "Sign out"}
          </button>
        </header>
        <h1 class="text-4xl font-semibold tracking-tight">My list</h1>
        <p class="text-stone-500 mt-2">A private checklist for your day.</p>
        <form
          class="flex gap-2 my-7"
          onSubmit={(e) => {
            e.preventDefault();
            if (!title.trim() || pending) return;
            setPending(true);
            void run(async () => {
              await add({ title });
              setTitle((t) => (t === title ? "" : t));
            }).finally(() => setPending(false));
          }}
        >
          <input
            class="flex-1 min-w-0 bg-white rounded-lg border border-stone-300 px-4 py-3"
            aria-label="New task"
            maxLength={140}
            placeholder="What needs doing?"
            value={title}
            onInput={(e) => setTitle(e.currentTarget.value)}
          />
          <button
            class="cursor-pointer bg-emerald-800 disabled:opacity-60 rounded-lg text-white px-5"
            disabled={pending || !title.trim()}
          >
            Add
          </button>
        </form>
        {error && (
          <p role="alert" class="text-red-700 mb-4">
            {error}
          </p>
        )}
        {tasks && (
          <section class="rounded-xl border border-stone-200 bg-white shadow-sm divide-y divide-stone-100">
            {!tasks.length && <p class="text-stone-500 text-center p-8">Add your first task above.</p>}
            {tasks.map((t) => (
              <div key={t.id} class="flex items-center gap-4 px-5 py-4">
                <label class="flex items-center gap-3 flex-1 cursor-pointer break-all">
                  <input
                    type="checkbox"
                    class="size-5 shrink-0 accent-emerald-700"
                    checked={t.done}
                    onChange={(e) => {
                      const input = e.currentTarget;
                      void run(async () => {
                        try {
                          await toggle({ id: t.id });
                        } catch (error) {
                          input.checked = t.done;
                          throw error;
                        }
                      });
                    }}
                  />
                  <span class={t.done ? "line-through text-stone-400" : ""}>{t.title}</span>
                </label>
                <button
                  class="text-stone-500 hover:text-red-700 text-xl cursor-pointer"
                  onClick={() => void run(() => remove({ id: t.id }))}
                  aria-label={`Remove ${t.title}`}
                >
                  ×
                </button>
              </div>
            ))}
          </section>
        )}
      </main>
    </div>
  );
}
