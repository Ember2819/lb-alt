import { useState } from "preact/hooks";
import { createClient, signOut, useAuth } from "pierkit/client";
import type app from "../server/index";

const client = createClient<typeof app>();
export function App() {
  const me = useAuth();
  const messages = client.usePaginatedQuery("messages", {}, { limit: 20 });
  const sign = client.useMutation("sign");
  const [name, setName] = useState("");
  const [body, setBody] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  async function submit() {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      await sign({ name, body });
      setBody((current) => (current === body ? "" : current));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPending(false);
    }
  }
  return (
    <main class="bg-amber-50 min-h-screen px-6 py-14 text-stone-900">
      <div class="max-w-lg mx-auto">
        {me.isSignedIn && (
          <button onClick={signOut} class="float-right underline text-sm cursor-pointer">
            Sign out
          </button>
        )}
        <h1 class="font-serif text-5xl tracking-tight mb-2">Guestbook</h1>
        <p>Leave a note for everyone who visits.</p>
        <form
          class="grid gap-3 py-8"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <input
            class="p-3 border border-stone-300 bg-white rounded-lg"
            value={name}
            onInput={(e) => setName(e.currentTarget.value)}
            maxLength={64}
            aria-label="Your name"
            placeholder="Your name"
            required
          />
          <textarea
            class="p-3 border border-stone-300 bg-white rounded-lg"
            value={body}
            onInput={(e) => setBody(e.currentTarget.value)}
            maxLength={500}
            aria-label="Message"
            placeholder="Message"
            required
          />
          {error && <p role="alert">{error}</p>}
          <button class="bg-stone-900 rounded-lg py-3 px-5 text-white cursor-pointer" disabled={pending}>
            Post note
          </button>
        </form>
        {messages.items?.length === 0 && <p>No notes yet. Write the first one above.</p>}
        {messages.items?.map((m) => (
          <article key={m.id} class="py-5 border-t border-amber-900/20 break-words">
            <strong>{m.name}</strong>
            <time class="ml-3 text-xs opacity-70">{new Date(m.createdAt).toLocaleString()}</time>
            <p class="whitespace-pre-wrap mt-2">{m.body}</p>
          </article>
        ))}
        {messages.items && !messages.done && (
          <button
            class="underline cursor-pointer"
            disabled={messages.loading}
            onClick={messages.loadMore}
          >
            Older notes
          </button>
        )}
      </div>
    </main>
  );
}
