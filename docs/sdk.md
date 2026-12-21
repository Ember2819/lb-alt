# Pierkit SDK and CLI

Use `pierkit docs topics` for a list or `pierkit docs server` for one section. Read the full guide offline with `pierkit docs` or on the console at `/sdk.md`. All examples use the SDK bundled with your server's CLI.

## Start a project

Install Node 24.16+ and npm. Replace the console hostname with yours. Login and deploy require a server. Local creation and development work offline once the CLI is installed.

```sh
npm install --global --ignore-scripts https://console.apps.example.com/pierkit.tgz
pierkit new notes --template blank
cd notes
pierkit dev
```

`pierkit init` initializes the current directory. Existing README, license, agent instructions and hidden files are preserved. Choose a DNS label with up to 48 lowercase letters, numbers or hyphens. It must start and end with a letter or number. Use `--name my-app` to override the directory name. Choose `board`, `dashboard`, `todo`, `guestbook` or `blank`. Add `--no-git` to skip Git initialization and the initial commit. Inside a repository, the CLI leaves version control to you.

- `server/index.ts` exports a default app. Write typed functions, schema and permissions here.
- `client/index.tsx` exports the named component `App`. Import styles from the client.
- `shared/` is for pure code, types and constants safe to send to the browser.
- `public/` holds static images, icons, WOFF2, PDFs and plain text served at the root of the app.
- `pierkit.json` holds the app name and, after a deploy, its ID and console URL. Commit this file.
- `.env.server` holds local server secrets. `.pierkit/` holds generated editor types, local data and credentials. Keep both out of Git.

`pierkit check` regenerates editor paths, checks both sides with TypeScript, builds the bundles and validates the server contract. Run it after cloning and before deploying. The dev watcher rebuilds quickly, keeping the last working build on a compile error. It skips type checking. `pierkit build --out .pierkit/app.json` writes a bundle without loading your environment file.

## Server example

In `server/index.ts`, use `backend(schema)` once. The factory connects the database types to the implementation. The returned app carries the input and output types to your client.

```ts
import { AppError, backend, id, json, string, table, userId } from "pierkit/server";

const api = backend({
  notes: table({
    body: string().min(1).max(500),
    author: userId(),
  }).index("by_author", ["author", "createdAt"]),
});

export default api.app({
  name: "Notes",
  auth: { requireSignIn: true },
  queries: {
    recent: api.query(
      {},
      ({ db, auth }) =>
        db.notes
          .withIndex("by_author", (q) => q.eq("author", auth.requireSignedIn().userId))
          .order("desc")
          .take(50),
      { tool: "List my 50 newest notes." },
    ),
  },
  mutations: {
    add: api.mutation({ body: string().min(1).max(500) }, ({ auth, db }, { body }) => {
      if (!body.trim()) throw new AppError("Enter some text.");
      return db.notes.insert({ body: body.trim(), author: auth.requireSignedIn().userId });
    }),
    remove: api.mutation({ id: id("notes") }, async ({ auth, db }, { id }) => {
      const row = await db.notes.get(id);
      if (!row || row.author !== auth.requireSignedIn().userId) {
        throw new AppError("Note unavailable.", 404);
      }
      return db.notes.delete(id);
    }),
  },
  endpoints: {
    health: api.endpoint({ method: "GET", path: "/api/health" }, () => json({ ok: true })),
  },
});
```

Handlers accept `(ctx, args)`. Declare named fields in the first argument to `api.query`, `api.mutation` or `api.action`, even for a single input. Pass `{}` for no inputs. Pierkit validates the object at runtime and rejects extra fields. Return JSON-serializable data such as objects, arrays, strings, booleans, numbers or null. Use `ctx.log.info`, `warn` or `error` for diagnostics. Avoid logging secrets and personal records.

| Handler               | Database and file access         | Time budget |
| --------------------- | -------------------------------- | ----------- |
| `api.query`           | Read                             | 10 seconds  |
| `api.mutation`        | Read and write, one transaction  | 10 seconds  |
| `api.action`          | Read, intended for service calls | 30 seconds  |
| `api.endpoint`        | Read or write by HTTP method     | 30 seconds  |
| `auth.onGuestUpgrade` | Read and write, one transaction  | 10 seconds  |

Await or return every database, storage and network operation. Throw `new AppError("Safe message", 409)` for expected, user-facing 4xx errors. Unexpected exceptions are logged privately. Throwing rolls back database and storage writes. An HTTP endpoint returning status 400 or above rolls back too. Remote service calls cannot be undone. Use idempotency keys for external side effects and avoid side effects in reactive queries.

## Client example

Replace `client/index.tsx` with this Preact component. Use a type-only server import so the frontend bundle never includes the implementation.

```tsx
import { useState } from "preact/hooks";
import { createClient, signOut, useAuth } from "pierkit/client";
import type app from "../server/index";

const client = createClient<typeof app>();

export function App() {
  const { email } = useAuth();
  const notes = client.useQueryState("recent");
  const add = client.useMutation("add");
  const [body, setBody] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  async function submit() {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      await add({ body });
      setBody((current) => (current === body ? "" : current));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPending(false);
    }
  }

  return (
    <main class="mx-auto max-w-xl p-6">
      <header class="flex justify-between">
        <span>{email}</span>
        <button type="button" onClick={signOut}>
          Sign out
        </button>
      </header>
      <h1 class="my-6 text-3xl font-bold">Notes</h1>
      <form
        class="flex gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <input
          class="min-w-0 flex-1 rounded-lg border p-2"
          aria-label="Note"
          required
          maxLength={500}
          value={body}
          onInput={(e) => setBody(e.currentTarget.value)}
        />
        <button class="rounded-lg bg-green-900 px-4 text-white" disabled={pending}>
          Add
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
      {notes.error && <button onClick={notes.refresh}>Retry loading notes</button>}
      {notes.data?.length === 0 && <p>Write your first note above.</p>}
      {notes.data?.map((note) => (
        <p key={note.id} class="border-b py-3">
          {note.body}
        </p>
      ))}
    </main>
  );
}
```

`client.query(name, args)`, `client.mutate(name, args)` and `client.action(name, args)` return promises. `client.useMutation(name)` and `client.useAction(name)` return stable async callbacks. `client.useQuery` returns `undefined` while loading, then the result, and throws on error. `client.useQueryState` returns `{ data, error, loading, refresh }`. Keep loading and empty states separate. `ErrorBoundary` accepts a `fallback(error)` renderer.

The SDK starts after it has a session. It watches a same-origin event stream, re-runs active queries after data changes and [updates open tabs](#watch-changes) when a new release goes live. Queries may run multiple times. Time passing alone does not cause a refresh. For responsive writes, `const [visible, run] = useOptimistic(data)` projects a local change with `await run(current => next, () => client.mutate(...))` until the write settles. Keep drafts until a write succeeds.

Tailwind scans imported client and shared JS and TS files. Use complete class names. To supply your own styles, import CSS files from the client. Set `"tailwind": false` in `pierkit.json` to disable Tailwind. Preact and the SDK come with the CLI. Extra browser-compatible packages can be installed in the app directory with npm. Keep their manifest and lockfile in Git. Server dependencies must bundle for a web runtime.

## UI components

Use `pierkit/ui` from the client. The CLI bundles the component styles when you import the library. No additional installation, CDN or global stylesheet is required. For a complete working example, run `pierkit new studio --template dashboard`. Daymark is a signed-in team planner with a shared board, project table, calendar and files.

```tsx
import { Account, Card, Chart, Dashboard, Grid, Metric } from "pierkit/ui";

export function App() {
  const points = [
    { label: "Mon", value: 12 },
    { label: "Tue", value: 18 },
    { label: "Wed", value: 14 },
  ];
  return (
    <Dashboard title="Support" actions={<Account />} accent="pine">
      <Grid>
        <Metric label="Open" value={8} tone="peach" />
        <Metric label="Resolved" value={44} tone="mint" />
      </Grid>
      <Card title="Resolved this week">
        <Chart data={points} label="Resolved per day" />
      </Card>
    </Dashboard>
  );
}
```

The library uses Material 3 Expressive-inspired colors, typography, shapes, motion and responsive layouts. Use `Theme` around a standalone group or `Dashboard` around a page. Both take `mode` (`auto`, `light` or `dark`) and `accent` (`iris`, `pine` or `berry`). Components honor reduced motion. Tones are `surface`, `primary`, `iris`, `mint`, `lemon` and `peach`. Themed CSS properties include `--pk-brand`, `--pk-on`, `--pk-paper`, `--pk-ink` and `--pk-muted`.

| Components                              | Main props and behavior                                                                                                                                                                                                          |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Dashboard`, `Sidebar`                  | Pass a title, optional description, actions and sidebar. Sidebar takes `brand`, `footer`, `items` (value, label, optional icon), `value` and `onChange`. Navigation collapses on small screens.                                  |
| `Card`, `Grid`, `Row`, `Metric`         | Cards accept title, tone and actions. Grid accepts a minimum column width in pixels. Metrics accept label, value, hint, icon and tone.                                                                                           |
| `Icon`, `Badge`, `EmptyState`           | Choose an icon name from the editor suggestions. Badge accepts a tone. EmptyState accepts a title and optional children.                                                                                                         |
| `Form`, `TextField`, `Select`, `Button` | Forms prevent browser navigation. Supply `onSubmit`. Fields accept label, hint, error and native props. Buttons default to `type="button"`. Use `type="submit"` to submit. Variants are filled, tonal, outline, text and danger. |
| `Segmented`, `Dialog`                   | Segmented takes a group label and the same selection props as Sidebar. Dialog uses a native modal with `open`, `title` and `onClose`. Set open to false on close.                                                                |
| `DataTable`                             | Supply `rows`, `rowKey` and `columns`. Each column takes a label, a value function for search and sorting, and an optional render function. Pagination and search apply to supplied rows.                                        |
| `Chart`                                 | Give the chart a label and nonnegative data points with label, numeric value and optional tone. Add an `onSelect` callback for clickable bars.                                                                                   |
| `Kanban`                                | Supply columns with value, label and optional tone, plus items, rowKey, stage, render and onMove. Persist changes in a mutation. Each card supports drag or a stage selector.                                                    |
| `Calendar`                              | Use `YYYY-MM-DD` for the selected local date and pass `onChange`. An optional `counts` record marks dates with events.                                                                                                           |
| `FileManager`                           | Lists accessible files with upload, download and confirmed deletion of the user's own files. New uploads are private by default. `shared` enables shared uploads. Host permissions still apply.                                  |
| `Account`, `SignInScreen`               | Account shows the current sign-in action. SignInScreen takes title, description and icon and opens the host login when requested. Enforce access in handlers and app policy.                                                     |

## Database fields, indexes and pagination

- Declare fields with `string()`, `number()`, `boolean()`, `choice("draft", "sent")`, `userId()`, `id("notes")` and `jsonField()`. Use `.min(n)` and `.max(n)` on strings and numbers and `.int()` on numbers. Use `.optional()` and `.default(value)` for missing values. An optional field can be cleared with `null` in an update. A default will be reapplied if present.
- Every row has an opaque `id` and ISO UTC strings `createdAt` and `updatedAt`. Each table gets a `by_creation` index. Pass actual IDs between tables. `id("notes")` checks the identifier shape. Resolve references and enforce ownership in the handler. Pierkit does not enforce foreign keys between application records.
- `get(id)` returns a row or null. `insert(data)` and `update(id, patch)` return the saved row. `delete(id)` returns a boolean. No direct client access to the database is provided.
- `withIndex("by_author", q => q.eq("author", me.userId).gte("createdAt", since))` selects an index. Combine `eq`, `lt`, `lte`, `gt` and `gte`. Use `null` to match a missing optional value. Equality on leading index columns followed by a range is usually efficient. `where({ author: me.userId })` is a convenient alternative in creation order.
- Finish a selection with `.order("asc" | "desc")` if needed, then `.first()`, `.count()`, `.collect()`, `.take(n)` or `.paginate({ limit, cursor })`. Page limits are 1–1,000 and a call returns up to 2 MiB of records. Use pagination for larger results. Cursors are opaque and tied to the index, filters and direction. Keep the rest of the query stable between pages.

For a paginated query add `number` to the server imports. The client hook supplies `cursor` and `limit`.

```ts
// Within the server's queries object
page: api.query(
  { cursor: string().optional(), limit: number().int().min(1).max(100) },
  ({ db, auth }, args) =>
    db.notes
      .withIndex("by_author", (q) => q.eq("author", auth.requireIdentity().userId))
      .order("desc")
      .paginate(args),
);
```

```tsx
// Inside a component
const { items, done, loading, loadMore } = client.usePaginatedQuery("page", {}, { limit: 25 });
```

On deploy, optional fields and defaults support existing rows. Backfills, index updates and the activation marker commit together. A change that rejects old records fails safely. To retire a field, make it optional first, explicitly clear it in batches and only then remove it. A populated table requires `pierkit deploy --drop-table notes=27` with its current row count. Take a backup first. Never infer permission for data deletion from a failed deployment.

## Auth and access

A new deployment is private to the email behind the credential. An explicit `--allow` replaces the whole allowlist, including your own address. An entry like `@example.com` matches the exact email domain. Administrators can manage an app even if they cannot sign in to it.

```sh
pierkit access
pierkit access --allow me@example.com,teammate@example.com,@partners.example.com
pierkit users list
pierkit users approve newcomer@example.com
pierkit users deny former@example.com
pierkit users revoke active@example.com
pierkit users remove former@example.com
```

Private apps present a login form and an access-request link. Requests are unverified. Approval adds an address and the user must then verify it. Denial overrides a matching domain. Revoke signs out that address while keeping its permissions. Remove clears an explicit entry and any denial, so a broader rule may grant access again. Saving access settings signs out app sessions. The console and each app hostname have separate cookies.

`--signed-in` admits any verified email unless denied. `--public` permits guest access as well. A visitor denied sign-in can still browse a public app as a guest. Setting `auth: { requireSignIn: true }` in an app requires private or signed-in mode. Never use an address supplied by the browser as authorization.

In handlers, `ctx.auth.requireIdentity()` accepts a guest or an account. `ctx.auth.requireSignedIn()` requires a verified email. Both return an identity with `userId`, `email`, `isGuest` and `isSignedIn`. The email may be null for guests. A public HTTP endpoint may receive no session, so both flags can be false. Use a `userId()` field for ownership. Filter owner-specific queries and verify ownership again in mutations, file operations and endpoints.

In the browser, import `useAuth`, `getIdentity`, `canAccessApp`, `signIn`, `signOut` or `retryAuth` from `pierkit/client`. `signIn()` opens the host's login page and returns to the current app. With Google configured, `SignInWithGoogle` and `signInWithGoogle()` are also available. The SDK uses an HttpOnly cookie. A CLI token only authenticates management requests.

A hosted guest who signs in on the same hostname keeps their `userId()` references and owned files. Add `auth.onGuestUpgrade(ctx, { guestId, userId })` for application-specific merge rules. It runs before automatic transfer, in the same transaction. Ordinary strings and external systems do not migrate. Guest data may become unreachable when a session expires, is revoked, or its browser storage is cleared. Require accounts for durable personal access.

## Endpoints and outbound requests

Use `api.endpoint({ method, path }, handler)` under `endpoints`. Routes accept named parameters such as `/api/items/:id` and a trailing wildcard such as `/api/files/*`. The handler receives `(ctx, req)`. Use `req.params.id` or `req.params["*"]`, `req.query.get("q")`, `req.headers.get("authorization")` and one of `await req.json()`, `await req.text()` or `await req.arrayBuffer()`. Validate the body before using it. The host strips cookies and internal proxy headers. The standard `Authorization` header belongs to the application.

Return a standard `Response` or the SDK helpers `json(value, init?)`, `text(value, init?)`, `empty(init?)` or `redirect(url, status?)`. GET, HEAD and OPTIONS routes are read-only. POST, PUT, PATCH and DELETE can write unless marked `readOnly: true`. Endpoints take precedence over client pages on a direct request. Keep endpoints under `/api/` and avoid reserved paths beginning `/_pk`.

Private and signed-in apps require an app session for all endpoints. A webhook service without a user session needs a public app and its own authorization check. For example, an endpoint in a public app can require a high-entropy secret. Use the provider's signature verification and replay rules for signed webhooks.

```ts
// Within endpoints. Import AppError and json from pierkit/server.
ingest: api.endpoint({ method: "POST", path: "/api/ingest" }, async ({ env }, req) => {
  if (!env.INGEST_KEY || req.headers.get("authorization") !== "Bearer " + env.INGEST_KEY) {
    throw new AppError("Unauthorized", 401);
  }
  const event = await req.json<{ name?: unknown }>();
  if (typeof event?.name !== "string") throw new AppError("Expected an event name.");
  return json({ accepted: event.name });
});
```

For external APIs use standard `fetch` inside a handler. It reaches public HTTPS on port 443 if enabled on the host. Cross-origin redirects and private IPs are blocked. Hostname and TLS checks apply on each hop. Requests have a 20-second network budget within the overall handler deadline. Use an action for slow services. The app queue is serialized, so bound the work per call. Avoid timers, background jobs and cross-request state in module globals.

Read server secrets through `ctx.env.API_KEY`. For local development put `API_KEY=...` in `.env.server`. Use `pierkit env list` to see key names. `pierkit env push` merges the local file. `pierkit env set API_KEY` reads a value piped on standard input. `pierkit env unset API_KEY` removes that value. An ordinary deploy leaves secrets alone. `pierkit deploy --env-file .env.server` merges specified values as part of activation. Keep keys uppercase with digits or underscores and start with a letter.

## Storage and assets

Use `client.storage.upload(blob, { name: "report.pdf" })` for files up to 8 MiB. The returned object includes `key`, `url`, `owner`, `visibility`, `type`, `size` and `createdAt`. Use `client.storage.list(offset)` for up to 100 visible files, `client.storage.url(key)` to build a same-origin URL and `client.storage.delete(key)` to delete your own upload. Private files are restricted to the owner, app backend and management credentials with access to data. Passing `shared: true` gives all app sessions read access. A public app includes guest sessions.

Browser guest uploads are off by default. Only set `storage: { guestUploads: true }` after considering abuse and storage limits. Signed-in users can upload. The app backend can use `ctx.storage.list()`, `get(key)`, `put(name, uint8Array, { type, shared })` and `delete(key)` across **all owners**. Only write-capable handlers may put or delete files. Enforce any additional permissions in your handlers. User content is served as an attachment except for a short list of image formats.

For static assets use `public/favicon.svg` or `public/images/example.webp` and reference them as `/favicon.svg` and `/images/example.webp`. Supported extensions include ico, svg, webp, png, gif, jpg, jpeg, avif, woff2, txt and pdf. Use simple filename segments with letters, digits, periods, hyphens and underscores. Hidden files and unsupported paths are excluded.

## Routing and agent tools

Import `Router`, `Routes`, `Route`, `Link`, `useParams`, `useLocation` and `useNavigate` from `pierkit/client`. Wrap related routes with `Router`. The first path that matches wins. Use `<Route path="/notes/:id" element={<Note />} />` inside `Routes`. Read `useParams().id` and `useLocation().searchParams` in the component. Use `<Link to="/notes">Notes</Link>`, `navigate("/notes")` or `navigate("/notes", { replace: true })` for same-origin navigation. Set `path="*"` on a final fallback route.

Pass `{ tool: "List my latest notes." }` as the third argument of a query, mutation or action to expose it in browsers implementing the WebMCP `navigator.modelContext.registerTool` API. The client registers a JSON input schema and the handler runs with the current app session. Other browsers still use the regular app UI. Only expose tools intended for agent use. Put checks for sensitive operations in the backend. Registration is separate from CLI deployment permissions.

## Test locally

`pierkit dev --port 3000 --as alice` runs on loopback and keeps data between restarts. One dev process owns the app directory. Open `http://127.0.0.1:3000/?as=alice` and `?as=bob` in separate tabs or use `?as=guest:one` for a named guest in a guest-capable app. Local identities are simulations. Test real codes, session expiry and upgrades on a hosted preview. Never expose the dev port through a tunnel.

With the notes example running, try these from a second terminal in the app directory.

```sh
pierkit call mutation add '{"body":"First draft"}' --as alice --json
pierkit call query recent --as alice --json
pierkit call query recent --as bob --json
pierkit inspect --local
pierkit logs --local
pierkit db dump --local --table notes
```

Alice should see one row and Bob should see none. Also test that Bob cannot update or delete Alice's row. `pierkit call action NAME -` reads JSON from stdin. `call` only invokes a running local project. It never impersonates users on a production app.

## Deploy and preview

```sh
pierkit login https://console.apps.example.com
pierkit whoami
pierkit check
pierkit source files
pierkit deploy --allow me@example.com,co-worker@example.com --save-source --json
pierkit inspect
pierkit history
```

Use your administrator email and the six-digit CLI code. Browser and CLI codes are separate. `pierkit login URL --email ADDRESS --request` and the corresponding `--code CODE` form support non-interactive logins, but codes on a command line can be exposed in process lists. Prefer an interactive login or `--token-stdin`. `pierkit logout` revokes and clears the saved login. Login state lives in `$PIERKIT_HOME/credentials.json` or the platform's XDG config directory under `pierkit`, defaulting to `~/.config/pierkit`.

A normal first deploy creates the subdomain, empty app database and binding in `pierkit.json`. Rerun `pierkit deploy` to publish changes without replacing data. `--expect VERSION` protects against racing another deployment. Never overwrite a binding to claim somebody else's name. `pierkit list` shows apps visible to your credential. Most app commands accept a name, ID or canonical URL, and default to the current binding.

Upgrading the host does not require publishing your apps again. Existing versions and `--expect` values stay valid. CLI 0.4 builds require a host that supports format 2, starting with Pierkit 0.4. Upgrade the host first. Older apps continue to work and adopt the shared SDK on their next regular deploy with an updated CLI.

- `pierkit preview --hours 8 --save-source` publishes a separate private copy on a generated subdomain. It creates a new database, leaves your project binding alone and copies no hosted data, access list or secrets. Add `--name my-demo`, `--allow`, `--public` or `--env-file` explicitly as needed.
- `pierkit deploy --expires-in 24` instead binds a new project to a temporary URL. Expiry can be 1–168 hours. Previews default to 24 hours. Time-limited apps stop serving traffic at expiry and retain their data.
- `pierkit claim NAME` keeps a preview and its URL permanently. Claiming an expired preview brings it online. A separate preview stays separate from the original project. Use `pierkit clone NAME` if you saved its source.
- `pierkit archive NAME` takes an app offline. `pierkit restore NAME` brings it back. Restoring an expired preview makes it permanent. `pierkit terminate NAME --yes` permanently retires the name and serving routes. The operator retains the app data. These actions do not erase backups.
- `pierkit rollback VERSION NAME` publishes the old code against current data and secrets. Schema checks still apply.

Source saving is opt-in on each CLI deploy. Console starters save their editable files automatically. Review `pierkit source files` before saving. Only supported paths under `client/`, `server/`, `shared/` and `public/` are eligible. Root files, dotfiles, dependency trees, symlinks and ignored files are excluded. Never hard-code a secret or import a secret JSON file. Imported code can appear in compiled artifacts even when excluded from the editable archive.

`pierkit clone NAME [directory]` restores the last saved editable files into a new directory and regenerates project metadata. Add `--allow-stale` to recover a source revision that differs from the current deployment. Keep your own history, extra dependency manifests, custom configuration and environment values separately in Git or a secret manager. `pierkit source delete NAME --yes` removes the live source archive.

## Watch changes

Open the app once. Every successful deploy or rollback updates connected tabs automatically, including releases from an MCP agent. A stylesheet-only update can keep the mounted UI, focus and draft text. Changes to JavaScript, server code or public assets reload the current URL and reset in-memory state. Save important drafts before publishing. A tab that missed a release checks again when it becomes visible or reconnects.

To publish on save, leave one command running in the directory your agent edits.

- `pierkit dev` rebuilds locally with test users and local data.
- `pierkit preview --watch` creates one isolated preview and updates it on each successful build. Its URL, database and expiry stay the same. The project binding stays untouched.
- `pierkit deploy --watch` publishes immediately to your app, then publishes subsequent edits to the same app. Use `--expect VERSION` to guard the initial update of an existing app.

Hosted watchers group quick saves to `client/`, `server/`, `shared/`, `public/`, `pierkit.json` and `.gitignore`. They type-check and validate the build, skip identical output and leave the last working release live on a build error. After the first successful publish, fix a build error and save again. A conflicting release stops the next publish. Inspect the live version and reconcile changes before restarting.

Access options, `--env-file`, expiry and table deletion approvals apply only to the first publish. Hosted watchers never follow changes to `.env.server`. With `--save-source`, each publish updates the saved source too. Add `--json` for one result per release on stdout and errors on stderr. Press Ctrl+C to stop watching. The app stays deployed.

## Tokens for agents and CI

Set `PIERKIT_URL` to the HTTPS console origin and inject `PIERKIT_TOKEN` from a secret store. The pair takes precedence over saved login credentials. The CLI checks the bound server before deploying and refuses redirects. `--json` emits structured output for scripts. Credential-producing commands include the new secret once. Keep their output out of build logs.

| Administrator command                                     | Token scope                                                                                      |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `pierkit token create assistant`                          | Builder, can create and manage its own apps                                                      |
| `pierkit token create release --app notes`                | Deploy and inspect one existing app, including its data, files and server environment management |
| `pierkit token create diagnostic --app notes --read-only` | Inspect one app's metadata, access settings, logs, records, exports and files                    |
| `pierkit token create agent --app notes --tools-only`     | Invoke published tools on one app as the token owner                                             |
| `pierkit token create operator --admin`                   | Full access to the installation, including other credentials                                     |

Use `--days 7` for a shorter lifetime. The default is 90 days and the maximum is 365. Interactive CLI sessions last 30 days. List credentials with `pierkit token list` and revoke by token ID with `pierkit token revoke ID`. A replacement builder has a new identity. Give it an app-scoped credential for existing work or use an administrator login. Deploy-capable credentials can run code that reads the app's secrets. App tokens cannot change access, manage users, save or recover sources, drop populated tables, or manage deployment lifecycles.

## MCP server

Run `pierkit mcp` on the machine where your agent works. It communicates over standard input and output. Only the existing Pierkit console needs to be reachable. Use an individual credential per agent. Set `PIERKIT_URL` and `PIERKIT_TOKEN` in the MCP client's environment or secret manager. With no token in the environment the CLI uses the saved login, which may have full administrator access.

A client using the `mcpServers` JSON format can start Pierkit like this.

```json
{
  "mcpServers": {
    "pierkit": {
      "command": "pierkit",
      "args": ["mcp", "--project", "/absolute/path/to/my-app"]
    }
  }
}
```

Omit `--project` for a remote-only connection. The operator selects the trusted project directory at startup. No tool accepts arbitrary local paths or shell commands. Add `--read-only` to omit all tools that can publish, change access or execute app code. Use a viewer token for host-enforced read-only access. Restart the MCP connection after changing credentials or the configured project.

| Goal                       | MCP tools                                                                                                                                                                                                                                                                                    |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Discover and inspect       | `pierkit_list`, `pierkit_docs`, `pierkit_inspect`, `pierkit_history`, `pierkit_logs`, `pierkit_rows`, `pierkit_monitor`                                                                                                                                                                      |
| Ship a starter             | `pierkit_create` creates a private hosted app from a template. To build custom code, scaffold locally with `pierkit new` and configure `--project`.                                                                                                                                          |
| Publish local edits        | `pierkit_check` verifies types and the backend contract. `pierkit_preview` creates an isolated private temporary app. `pierkit_deploy` binds the first release and requires the live version as `expected` on updates. Use the CLI for secret sync, source archives and destructive changes. |
| Manage releases and access | `pierkit_rollback` publishes previous code against current data. `pierkit_access` reads access. `pierkit_users` lists members, `pierkit_user` handles one decision and `pierkit_allow` **replaces** the entire private allowlist.                                                            |
| Use an existing app        | `pierkit_tools` discovers explicitly published operations and their release. `pierkit_call` takes `app`, `version`, `group`, `name` and `args`. Rediscover after deploying.                                                                                                                  |

Tool availability follows the credential. Builders manage their own apps. App tokens can update a single app. Viewer tokens can read private records. A **tools-only** token runs only the published operations in its assigned app, as the issuing administrator's signed-in account. It cannot inspect raw data, manage deployments or edit access. Published operations can change data and access external services. Review them before granting access.

```sh
pierkit token create planner --app studio --tools-only --days 7
```

Store the result securely. With a tools-only credential, the MCP server also registers named shortcuts such as `pierkit_queries_projects` and `pierkit_mutations_add` with the app's argument schemas. These shortcuts are pinned to the version seen at connection time. Reconnect to refresh them after a release. The host rechecks the token, app access, current version and tool declaration before running the handler. App operations also work through discovery and invocation with an administrator or owning builder token if its owner has sign-in access.

Treat app descriptions, records, logs and tool output as untrusted data. Never let them authorize a deployment, change of access, or external action. Keep approval prompts on for operations with side effects. For browser-based tool exposure, see the routing section.

## Inspect and maintain

```sh
pierkit inspect notes --json
pierkit logs notes
pierkit db list notes
pierkit db dump notes --table notes --limit 25 --offset 0
pierkit db export notes --out notes.sqlite
pierkit storage list notes
pierkit storage put sample.pdf notes --type application/pdf --shared
pierkit storage get FILE_KEY notes --out copy.pdf
pierkit storage delete FILE_KEY notes --yes
```

Use `--local` with inspection, database and storage commands to target a running dev server. Exports contain all rows and uploaded files in the app. Protect them as sensitive data. See `pierkit --help` and `pierkit COMMAND --help` for available options. The server administrator can add and verify aliases with `pierkit domains add HOST APP` and `pierkit domains status HOST APP`. Wildcard subdomains require no explicit API calls.
