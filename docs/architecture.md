# How Pierkit works

Pierkit is for one Linux host with a trusted group of builders. It packages the common parts of small internal applications so an agent can ship a useful service with very little infrastructure work. This is an independent implementation inspired by the workflows in [Lakebed's reference](https://docs.lakebed.dev/reference/). Existing Lakebed source needs adaptation to Pierkit's SDK.

## Request flow

1. Wildcard DNS sends an application hostname to the server. For built-in HTTPS, Caddy asks a private listener whether a hostname belongs to the console, a live application or a verified alias. Only approved hosts qualify for on-demand certificates. The gateway checks the hostname on every request too.
2. The console handles installation administration, credentials, releases, access, inspection and the CLI tarball. App hosts handle sign-in, public assets, typed procedure calls, file operations, custom HTTP endpoints and a server-sent events stream. An app endpoint never handles management traffic.
3. Session tokens are opaque, host-bound, HttpOnly cookies. Hosted HTTPS uses the `__Host-` prefix. The host rechecks app access on each operation, including work queued behind changes to a deployment. Protected apps gate their client bundles, endpoints and files as well as their database calls.
4. Static requests, session checks, subscriptions and file operations need no backend worker. For a handler call, the service loads the app's backend bundle and opens an isolated SQLite connection. The backend JavaScript runs in a Deno subprocess started without filesystem, environment, subprocess or network permissions. The trusted service validates its database, file and fetch messages. Application code never runs inside the Node.js control process.
5. Calls to one app are serialized. An invocation gets a SQLite transaction, an authenticated identity when available, and that app's environment. On a committed change the gateway sends an invalidation event. Subscribed clients fetch fresh results. Other apps have their own queues, although all share host CPU, disk and memory.
6. After activation, a release event tells open tabs to check their session and version. For consecutive CSS-only changes, the host tracks bundle fingerprints in memory and the browser replaces the stylesheet once it loads. Other changes and unknown fingerprints trigger a full page reload. Tabs also check on return to the foreground, network recovery and missed heartbeats. These checks do not start backend workers.

## Worker scheduling

A shared queue admits one pending call per app in arrival order. A busy app's remaining requests wait in its own queue. Deployments use the same capacity for their temporary validation workers. Workers are never reassigned between apps. An idle worker can be closed and a fresh sandbox started in its place. The host checks access again when the app gets its turn.

The normal worker count is bounded by `maxWarm`, two slots per available CPU, and one slot per 160 MiB after a 144 MiB gateway allowance, with a minimum of one slot. These are sizing estimates. The runtime checks available memory while busy, discounts reclaimable inactive file cache and rechecks limits on new work after inactivity. Under pressure it drops idle workers and temporarily lowers concurrency. See [resource allocation](operations.md#resource-allocation).

## Deployment and data

The CLI type-checks and bundles the app locally and submits versioned JavaScript, CSS, static assets and, optionally, source files and secret updates. The host validates the bundle, loads its manifest in a temporary worker without secrets and checks the database change. It does not execute an app's npm install or arbitrary build script. The web console deploys prebuilt versions of the same starter projects.

The host and the app have separate versions. A fingerprint of the browser runtime and component styles travels in the HTML, session and event stream. When it changes, tabs load the matching runtime without creating a release or invalidating the app's deployment version. The host assembles browser responses only after the normal app and session checks.

Format 2 bundles reference the v1 runtime. The gateway supplies the client SDK, shared Preact instance, UI components and requested UI styles. Only the permission-restricted worker binds the server SDK and evaluates a backend. The worker still verifies the manifest against the one stored at deployment. Changes to runtime bindings must preserve existing exports and schema semantics. Introduce a new format and keep the old loader for incompatible changes.

Format 1 releases retain their embedded dependencies. A compatibility layer connects the older SDK's event subscription to the host's current reload logic. It is scoped to that script and leaves other browser streams alone. Upgrades never recompile saved sources or rewrite release archives. Archived apps, previews and rollback targets use the same readers.

All state lives outside the checkout. `data/control.sqlite` holds application metadata, release history, aliases, editable archives, encrypted environment values, login state, credential hashes, logs and usage. `data/apps/APP_ID.sqlite` stores records, schema, file metadata, binary uploads and the active version marker. Each database uses SQLite WAL and full synchronous commits. Rows are validated JSON with generated IDs and timestamps. Declared indexes become SQLite expression indexes. Pagination uses a keyset cursor bound to its query and a stable sequence for ties.

A deployment first writes a pending entry to the control database. It commits schema changes and an activation marker together in the app database. The control database then publishes the new release and clears the pending entry in a transaction. A restart uses the marker to finish an interrupted publish or discard uncommitted work. An inconsistent marker blocks serving the affected application. Keep enough free space for both databases and any temporary migration data.

`config/host.json` holds the administrator list, master key and external provider secrets. Application environment values in the control database are protected with AES-256-GCM and bound to the application. Application data, stored releases and logs are otherwise ordinary files. Backups contain all required key material. Protect the disk, Docker daemon and backups as described in [operations](operations.md).

## Identity and trust

Email addresses are normalized to lowercase and act as account identifiers. Stable opaque user IDs are derived from verified addresses and the installation key. Address ownership changes may give a new mailbox owner access to old records. Revoke access during offboarding and review accounts before recycling addresses. Display names and user IDs alone are never credentials. Private policy, denial overrides and handler-level ownership checks serve different purposes.

Each email code is tied to the app, hostname, email and login purpose. A code is valid for up to ten minutes with up to five verification attempts. A fresh request supersedes the old challenge for the same context. Sending is throttled by address, client IP, challenge and installation. Unauthorized email requests receive the same generic response as authorized requests. The service persists keyed code digests. With WorkOS the provider must also verify the code and return a verified address. Provider tokens stay server-side and are discarded. Console browser sessions last 12 hours. Application sessions default to seven days.

Anyone who can deploy an app can read its database and secrets through their own code. App authors are trusted by the operator. The worker has a restricted permission set and resource budgets, but the host shares a kernel and a container across workers. A Deno worker is not a dedicated VM. Separate mutually untrusted authors onto different installations. Run sensitive workloads behind network controls, keep app secrets narrowly scoped, and review agent-generated code before granting access to real data.

Guest/public access is independent of the right to deploy. The self-hosted service requires a credential even for temporary previews. There is no anonymous code hosting, public inspection switch, billing system or hosted support service. The console supports explicit read-only access to one app through a revocable viewer token.

## Runtime limits

These defaults target internal tools. Verify them against your workload before relying on them for a public service.

| Resource                                     | Default or limit                                                                                       |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| App database, including uploads              | 512 MiB per app, configurable                                                                          |
| App count, worker ceiling, retained releases | 100, 8, 5 respectively, configurable                                                                   |
| Worker                                       | 48, 64 or 96 MiB V8 old space depending on memory, automatic sleep                                     |
| Concurrent deployments                       | 3, subject to worker capacity                                                                          |
| Waiting for a worker                         | Up to 64 apps, 15 seconds per turn in the shared queue. Overload returns HTTP 503 with `Retry-After`   |
| Buffered request bodies                      | Shared budget from 21 to 128 MiB based on container memory, including queued requests                  |
| Queued calls per app                         | 64 including the current call                                                                          |
| Handler wall time                            | 10 s for queries, mutations and upgrades, 30 s for actions and endpoints                               |
| Bridge operations per call                   | 500, up to 64 outstanding                                                                              |
| Outbound `fetch`                             | Up to 10 per call, public HTTPS on port 443, 20 s deadline, 2 MiB response, same-origin redirects only |
| Deployment request                           | 20 MiB total JSON, compiled app up to 12 MiB, 256 static assets                                        |
| Editable source                              | Up to 512 eligible files within the deployment request                                                 |
| App schema                                   | 64 tables, 128 fields per table, 16 indexes per table, 8 columns per index                             |
| Inputs, records and query pages              | 256 KiB per procedure input or record, up to 1,000 rows and 2 MiB per selection                        |
| Procedure result                             | 2 MiB of JSON                                                                                          |
| Custom endpoint body                         | 4 MiB incoming                                                                                         |
| File uploads                                 | 8 MiB each, 30 per minute per IP and app for browser uploads                                           |
| App API traffic                              | 600 calls per minute per IP and app across procedures, endpoints and file operations                   |
| Sessions and live updates                    | 100 new guest sessions per minute per IP, up to 100 concurrent streams per IP and 2,000 total          |
| Logs                                         | 25 messages per invocation, 4,000 characters each, 250 recent entries per app                          |
| Audit and usage                              | 10,000 recent audit events and roughly 90 days of aggregate usage, swept periodically                  |

SQLite operations run in the host process. Large scans, long migrations and busy apps can affect other applications. Reactive updates invalidate at the app level. There is no replicated state, failover, zero-downtime upgrade, background task queue or general-purpose container deployment. Place integrations that require arbitrary binaries, private network access or long-running jobs in a separate service with a suitable authentication boundary.
