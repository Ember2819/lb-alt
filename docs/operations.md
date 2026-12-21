# Operating Pierkit

Run server commands from the Git checkout on the VM. The server script is `./pierkit`. Commands written as `pierkit` use the npm CLI and a console credential.

## Daily checks

```sh
sudo ./pierkit status
sudo ./pierkit doctor
sudo ./pierkit logs app
sudo ./pierkit logs caddy
```

The doctor opens the control database, runs a quick integrity check, starts a backend worker, checks your provider and resolves the console and a random wildcard hostname. DNS is advisory because the VM and your clients may have different resolvers. Caddy logs are available in public and internal modes. To stop following logs, press Ctrl+C. Application handler logs and usage are in the console.

Use `sudo ./pierkit stop` and `sudo ./pierkit start` for a planned shutdown. `sudo ./pierkit restart` recreates containers and picks up changed configuration. There is downtime during restarts. On VMs with less than 768 MiB of detected RAM, `sudo ./pierkit upgrade` keeps services stopped during the image build to free memory. If that build fails, it attempts to restart the previous containers. Keep disk usage, free memory, certificate renewal, email delivery errors, backup age and response times under observation. Docker health checks verify the gateway and control database. They do not exercise public DNS, real email delivery or every application.

## Monitoring

**Monitoring** refreshes every five seconds while the page is visible. Pause updates to inspect an app or use the refresh button to take another sample. Filter and sort the app list, then select an app for its logs and deployment history. The activity chart shows all visible apps over the selected period. Hover or focus a day for details.

- **Calls** are backend invocations and file operations recorded by the app. Static page and asset requests do not count. Failures are failed handler calls. These counters persist in the control database and use UTC days.
- **CPU** is the worker process time over elapsed time since the last sample, or since startup on its first sample. One fully used core is 100%. **RAM** is resident memory including shared pages, so totals can double-count pages. The Node gateway is shown separately. The container budget also covers shared overhead. Worker CPU and RAM are live samples only. Short-lived workers may finish between samples. Linux process counters that are unavailable show a dash.
- **Disk** sums the app database including files, its write-ahead log and retained compiled bundle sizes. It excludes source archives, the shared control database overhead, images, exports and backups. Check filesystem free space separately.
- **Busy** includes deployment checks. **Warm** workers are idle and reusable. **Waiting** counts apps queued for a slot. Sleeping apps have no resident worker. The dashboard reads existing metadata without opening app databases or running app code.

## Configuration

The live file is `/var/lib/pierkit/config/host.json`. Use `sudoedit`, then `sudo ./pierkit restart`. The containing directory is root-only. The file and data directory use UID 1000 for the unprivileged container. Keep the original `key`. A different key cannot open existing secrets or preserve user IDs. Keep the directory off shared storage and restrict Docker administration to trusted operators.

| Field                      | Default      | Effect                                                                   |
| -------------------------- | ------------ | ------------------------------------------------------------------------ |
| `domain`                   | required     | App suffix without a wildcard, protocol, port or path                    |
| `admins`                   | required     | Array of administrator email addresses with full control                 |
| `key`                      | generated    | 32 random bytes encoded as unpadded base64url                            |
| `tls`                      | `public`     | `public`, `internal` or `external`                                       |
| `workos`, `resend`, `smtp` | one required | [Email provider configuration](self-host.md#3-choose-one-email-provider) |
| `google`                   | absent       | Optional Google client ID and secret                                     |
| `network`                  | `true`       | Permit app handlers to fetch public HTTPS URLs                           |
| `customDomains`            | `true`       | Allow administrators to attach verified aliases                          |
| `sessionHours`             | 168          | App session lifetime, from 1 to 2,160 hours                              |
| `maxApps`                  | 100          | Total registered apps including previews, archived and retired names     |
| `maxWarm`                  | 8            | Ceiling on simultaneously running and idle backend workers combined      |
| `workerIdleSeconds`        | automatic    | Seconds to keep an idle worker, 0 to 3,600. Set 0 for immediate sleep    |
| `databaseMiB`              | 512          | Per-app SQLite size limit including files, indexes and unused pages      |
| `history`                  | 5            | Releases kept per app, including the live release                        |

Use `sudo ./pierkit email` for an interactive provider change. To add a second administrator, add an address to `admins` and restart. Existing administrator credentials are checked against the current list. Explicitly revoke old tokens before reusing an administrator address. Changing the base domain requires new DNS, TLS trust, updated Google redirect URIs if enabled, client logins, new app bindings and a review of aliases. Use a dedicated domain from the start.

The server defaults to `/var/lib/pierkit` and `/var/backups/pierkit`. To override them, set `PIERKIT_STATE` and `PIERKIT_BACKUPS` in the root command environment and keep using the same locations. Raising app limits increases disk and memory requirements. Reserve space for SQLite write-ahead logs, the control database, temporary exports, and a second copy during recovery.

## Resource allocation

Running `sudo ./install.sh` or recreating services with `sudo ./pierkit restart` or `upgrade` recalculates the application container limit. Pierkit leaves the larger of 192 MiB and one third of detected RAM to Linux, Docker and the HTTPS gateway, then bounds the container limit to 192–1,536 MiB. To override this on a shared host, use e.g. `sudo PIERKIT_MEMORY=512m ./pierkit restart` and keep that setting on subsequent server commands. Direct Compose invocation defaults to `1536m`.

The runtime reads the container CPU quota, memory limit and available memory. It starts workers only for backend calls and deployment checks. Each worker runs code from one app. If another app needs the slot, the host closes the least recently used idle worker. Apps keep their database, uploads and login sessions on disk. Keep durable state in SQLite because process memory disappears on sleep, restart or deployment.

The default idle timeout is 10 seconds up to 384 MiB of container memory, 20 seconds up to 768 MiB, 90 seconds up to 1,536 MiB and five minutes above that. Under memory pressure Pierkit stops retaining idle workers, lets running calls finish and admits one worker at a time until memory recovers. This overrides the configured idle timeout. Worker heap limits exclude native allocations and buffers. Large jobs can still exhaust a small VM.

Use **Server settings** and the refresh button to check the current limit and waiting count. A persistent queue means you may need shorter handlers or more server capacity. Setting `"maxWarm": 1` and `"workerIdleSeconds": 0` in `host.json` minimizes idle memory at the cost of a fresh worker on every call. The number of apps you can register is independent of these settings.

## Backup and restore

```sh
sudo ./pierkit backup
sudo ./pierkit backup /mnt/encrypted-backups/pierkit
```

Backup stops running services, archives `config`, `data` and `caddy` together, checks gzip integrity and resumes service. It prints the completed path. Schedule regular backups using your existing infrastructure and test restores on an isolated VM. Backups are private, **unencrypted** gzip tar archives. Encrypt off-host copies, restrict access, and set a retention policy. Never commit one or share one in a support request.

An archive includes application data, releases, file contents, saved sources, active sessions, provider credentials, master key and TLS private keys. It excludes any unsaved development files, the Docker images and the server checkout. Record the running Git revision alongside each backup.

To replace an existing installation from a **trusted** archive, use the original or a compatible checkout.

```sh
sudo ./pierkit restore /absolute/path/pierkit-backup.tar.gz --yes
sudo ./pierkit doctor
```

Restoration extracts and checks the archive in an adjacent staging directory. It takes down the existing services, retains their files in a timestamped `/var/lib/pierkit.previous.*` directory, moves the restored files into place and starts the services. The previous directory also contains private keys. Retire it only after testing recovery. Keep enough free disk for both copies. Restoring an older snapshot can revive previously revoked credentials and discard later changes. Review administrators, token lists, allowlists and provider keys before reopening traffic.

On a replacement VM with no installation, first clone the matching server code, then use `sudo ./install.sh --restore /absolute/path/pierkit-backup.tar.gz`. Avoid running two production copies of the same installation. Verify DNS, CA trust, operator login, a private app, its uploads, and a new deployment.

For an individual app, `pierkit db export requests --out requests.sqlite` downloads a consistent SQLite snapshot with its records and files. Inspect it offline or use it for data migration. It does not contain the host configuration, app secrets, users, frontend or source. Full-server restore takes a server backup, not a SQLite file.

## Upgrade

Review changes to the Git checkout before running any installer as root. Note the current revision with `git rev-parse HEAD`. Use the matching code and backup together if you have to revert.

```sh
git pull --ff-only
sudo ./pierkit upgrade
sudo ./pierkit doctor
```

**No app redeploys are required.** Run these commands once on the VM. The upgrade takes an offline backup, builds the new image and recreates the services. On hosts with at least 768 MiB of detected RAM, the original containers resume service during the build. For major changes, test with a restored backup before upgrading your primary VM.

Pierkit reopens the existing releases and databases. It needs no saved source, app checkout, agent token or per-app build. The host supplies the gateway, access checks, backend workers and live updates. Older apps get the current reload behavior on the next page load. Refresh a tab left open during the first upgrade to 0.4 to pick it up. After that, connected tabs detect a changed browser runtime on reconnect and reload the current URL. Save unsent drafts before upgrading.

Apps built with CLI 0.4 or newer also use the host's compatible client SDK, Preact, UI library and server helpers. Earlier releases keep the libraries already compiled into their code. They move to the shared SDK the next time you publish an app change with the updated CLI. Application code, generated Tailwind styles and third-party packages stay pinned to each release.

Upgrade the host before using a newer CLI. On development machines, install the CLI when you want its new commands or SDK types with `npm install --global --ignore-scripts https://console.apps.example.com/pierkit.tgz`. This is optional for running apps.

An **app** rollback is different. Use `pierkit history requests`, then `pierkit rollback VERSION requests`. This publishes the earlier code as a new release against current data. Incompatible schemas are rejected. Code rollback cannot reverse database writes, external effects, or secret changes.

## Troubleshooting

| Symptom                                | First checks                                                                                                                                                                                                                              |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Console hostname fails to resolve      | Verify the wildcard on the client network. Check exact record overrides, an incorrect AAAA record, VPN DNS, NAT reflection and DNS filtering.                                                                                             |
| Certificate error                      | Check the TLS mode and `sudo ./pierkit logs caddy`. In public mode check inbound TCP 80 and 443, CAA records and CA limits. In internal mode verify the root fingerprint and trust on each client.                                        |
| Login email never arrives              | Check the admin list or app allowlist, denial overrides, spam filter, email delivery logs, provider quotas and `sudo ./pierkit doctor`. Wait at least 45 seconds between requests. Only the newest code for a hostname and purpose works. |
| WorkOS accepts the key but login fails | Use the same environment's client ID and key. Check Magic Auth, sign-ups, WorkOS delivery and any additional authentication requirements.                                                                                                 |
| Agent gets 401 or 403                  | Run `pierkit whoami`. Check the URL, expiry, role and creator token. A builder sees only apps it created. CLI tokens cannot sign in to an app.                                                                                            |
| Upload or deploy returns 413           | Check the [limits](architecture.md#runtime-limits), reverse proxy body limit, file sizes and included source files.                                                                                                                       |
| Application looks stale                | Check `pierkit history` and `pierkit logs`. Ensure proxies allow unbuffered server-sent events. Reload a tab opened during a deploy.                                                                                                      |
| Database or worker unavailable         | Check disk, inode and memory pressure, verify the original master key, inspect host logs, then restart to recover interrupted deployments. Preserve the original data directory.                                                          |
| Installer reports ports in use         | Check for an existing proxy. Use external mode when the VM already terminates HTTPS.                                                                                                                                                      |
| Docker key checksum fails              | Stop and verify any upstream signing key change against Docker's official documentation before updating the installer.                                                                                                                    |
