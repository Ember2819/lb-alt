<img src="assets/icon.svg" alt="" width="60" height="60">

# Pierkit

**Deploy an internal web app from one TypeScript project.** Give your team or coding agent a token and a name like `requests`. Pierkit serves the frontend and backend at `https://requests.apps.example.com` with a persistent SQLite database, uploads, live updates and an email sign-in page.

[Install on a VM](docs/self-host.md) · [Build an app](docs/sdk.md) · [Agent instructions](templates/AGENTS.md) · [Operations](docs/operations.md) · [Security](SECURITY.md)

One Linux VM runs the console, app runtime and HTTPS gateway. New apps are private to the deploying operator's email. Share an app with individual addresses, a company email domain, any verified email, or the public. Your team can also launch a starter directly from the console.

![Pierkit console with the first application and agent setup controls](docs/images/console.png)

## Install on a fresh server

For light internal tools, start with **1 vCPU and 1 GiB RAM** on a Debian 13 or Ubuntu 24.04 LTS VM. Use a static address, sudo, Git and 20 GiB of local disk, plus space for your data and backups. A Proxmox VM works well.

Pierkit sizes itself automatically. Idle apps release their backend workers, and the next call wakes them up with the same database and sessions. Several apps can share a single worker slot. Check **Server settings** for the current limits or see [small VM guidance](docs/self-host.md#1-prepare-the-vm).

1. **Point a wildcard at the VM.** Add an A record for `*.apps.example.com`. To serve `requests.example.com` directly, use `*.example.com` instead. Add AAAA only if IPv6 reaches the VM. The wildcard covers `console` and every app. The apex can keep serving your website.
2. **Choose HTTPS.** For automatic public certificates, forward TCP ports 80 and 443 to the VM. For a LAN or VPN, use internal wildcard DNS and choose `internal`. An existing HTTPS proxy on the VM can use `external`.
3. **Get a hosted email login.** In the [WorkOS dashboard](https://dashboard.workos.com), enable [Magic Auth](https://workos.com/docs/authkit/magic-auth), allow sign-ups, and leave [WorkOS email delivery](https://workos.com/docs/email) enabled. Copy the client ID and secret API key from that environment. [AuthKit offers a free tier](https://workos.com/authkit). No mail server, sending domain or OAuth callback is required for email codes. You can also use Resend or an existing SMTP relay.
4. **Clone Pierkit and run the installer** on your VM.

```sh
git clone https://github.com/Ember2819/pierkit.git
cd pierkit
sudo ./install.sh
```

Enter `apps.example.com` (omit the wildcard), your administrator email, the TLS mode and the email settings. The installer sets up Docker when needed, generates the installation key, builds the pinned images and starts the services. Open `https://console.apps.example.com`, sign in and choose **New app**. For internal TLS, first [trust the VM's CA](docs/self-host.md#internal-tls).

## Deploy from your laptop or agent

Use Node.js 24.16+ with npm. Install the CLI from your own console. No registry account or separate SDK install is needed.

```sh
npm install --global --ignore-scripts https://console.apps.example.com/pierkit.tgz
pierkit login https://console.apps.example.com
pierkit new requests
cd requests
pierkit check
pierkit deploy --allow you@example.com,teammate@example.com --save-source
```

The final command prints the URL. **Include your own address** if you want access. Omitting `--allow` on the first deploy keeps it private to you. On later deploys, `pierkit deploy` preserves the existing rules and server secrets. Commit the generated `pierkit.json` binding to your app's Git repository.

Run `pierkit dev` for local development without a server account. Try `?as=alice` and `?as=bob` in separate tabs. The [SDK guide](docs/sdk.md) also ships with `pierkit docs`.

### Watch an agent build

Run **`pierkit preview --watch`** in the agent's app directory and open the printed URL. As the agent saves files, Pierkit checks and publishes the changes to the same private preview with its own database. Use **`pierkit deploy --watch`** when you want every successful edit to go live for your team. Press Ctrl+C to stop publishing.

Open tabs update after any successful deployment, including a one-off CLI or MCP deploy. CSS changes can apply in place. Code and asset changes reload the current URL. [How hot reload works](docs/sdk.md#watch-changes).

### Starter apps

| Starter           | What you get                                                       |
| ----------------- | ------------------------------------------------------------------ |
| `board` (default) | A shared team inbox with signed-in authors and live status changes |
| `dashboard`       | Daymark, a shared project planner with a board, calendar and files |
| `todo`            | A personal task list with indexed ownership checks                 |
| `guestbook`       | A paginated shared feed that supports guests                       |
| `blank`           | A typed query and an HTTP health endpoint                          |

## Build with Material 3 components

Start with `pierkit new studio --template dashboard` or import components from [`pierkit/ui`](docs/sdk.md#ui-components) in any client. The CLI automatically bundles the styles. Daymark is also available from **New app** in the console.

![Daymark planner built with Pierkit UI](docs/images/daymark.png)

## Give an agent access

Create a **Builder** credential in **Agent tokens** and put it in the agent's secret store as `PIERKIT_TOKEN`. Set `PIERKIT_URL=https://console.apps.example.com`. Give each agent a different credential. A builder can create apps and manage apps it created. For an existing project, scope the token to that app. For diagnostics, create a read-only token with `pierkit token create support --app requests --read-only --days 1`.

Send the agent this prompt after installing the CLI and injecting its credentials.

> Follow https://console.apps.example.com/agents.md and the generated AGENTS.md. Build a team equipment checkout app with Pierkit. Check it locally as two users. Deploy it for me@example.com and sam@example.com, save the editable source and report the URL and checks you ran.

Agent instructions are available at `/agents.md` and `/llms.txt` on your console. Use `--json` for scripts. A deploy token can run code with access to its app's data and secrets. Treat it accordingly.

### Connect an MCP client

Set the same environment variables in your agent client and register `pierkit` with arguments `["mcp"]`. Add `"--project", "/path/to/app"` to enable local project checks, previews and deployment. For an assistant that should only run published operations, create a **Tools only** token for one app. Review the [MCP setup and permissions](docs/sdk.md#mcp-server).

## Monitor applications

Open **Monitoring** in the console to see workers, memory, CPU and disk usage. Filter by worker state or failure, sort by usage and view 7 or 30 days of calls. Monitoring never wakes an app. See [what the numbers measure](docs/operations.md#monitoring).

![Pierkit monitoring page](docs/images/monitoring.png)

## What runs where

- **On the VM** — Caddy routes known hostnames. A Node.js service handles sessions, builds received from the CLI, app access, logs, versions and storage. Each active backend runs in a separate, permission-restricted Deno process. Application code has typed database access and a controlled HTTPS fetch bridge.
- **In an app** — Preact, a typed client, built-in routing, Tailwind and plain CSS. Add queries, mutations, actions and HTTP endpoints. Expose selected handlers as tools to compatible browser agents.
- **At the email provider** — WorkOS delivers and verifies one-time codes. With Resend or SMTP, Pierkit verifies the codes itself. Google sign-in is optional. App data stays on your server unless an app or operator sends it elsewhere.

Pierkit is an independent implementation inspired by [Lakebed](https://lakebed.dev/agents.md). Its CLI and SDK have their own API. It targets one server and trusted app authors. Internet visitors can use apps you publish, but only authorized operators and agents can deploy code or inspect data. See the [architecture and limits](docs/architecture.md) before hosting sensitive or high-traffic workloads.

## Operate and contribute

**Upgrade Pierkit once on the VM.** Existing apps keep their releases, data and URLs. They pick up host updates even if you never saved their source. No per-app deploy or agent credentials are needed. See [how upgrades work](docs/operations.md#upgrade).

```sh
sudo ./pierkit doctor
sudo ./pierkit backup
git pull --ff-only
sudo ./pierkit upgrade
```

Backups include the master key, provider credentials, all applications and TLS state. Protect and copy them off the VM. See [restore and upgrade procedures](docs/operations.md), [contributing](CONTRIBUTING.md) and the [MIT license](LICENSE).
