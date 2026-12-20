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

Use `sudo ./pierkit stop` and `sudo ./pierkit start` for a planned shutdown. `sudo ./pierkit restart` recreates containers and picks up changed configuration. There is downtime during restarts. Keep disk usage, free memory, certificate renewal, email delivery errors, backup age and response times under observation. Docker health checks verify the gateway and control database. They do not exercise public DNS, real email delivery or every application.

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
| `maxWarm`                  | 8            | Maximum number of cached app runtimes                                    |
| `databaseMiB`              | 512          | Per-app SQLite size limit including files, indexes and unused pages      |
| `history`                  | 5            | Releases kept per app, including the live release                        |

Use `sudo ./pierkit email` for an interactive provider change. To add a second administrator, add an address to `admins` and restart. Existing administrator credentials are checked against the current list. Explicitly revoke old tokens before reusing an administrator address. Changing the base domain requires new DNS, TLS trust, updated Google redirect URIs if enabled, client logins, new app bindings and a review of aliases. Use a dedicated domain from the start.

The server defaults to `/var/lib/pierkit` and `/var/backups/pierkit`. To override them, set `PIERKIT_STATE` and `PIERKIT_BACKUPS` in the root command environment and keep using the same locations. The Compose memory limit defaults to `1536m` and can be overridden with `PIERKIT_MEMORY`. Raising app limits increases disk and memory requirements. Reserve space for SQLite write-ahead logs, the control database, temporary exports, and a second copy during recovery.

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

Upgrade takes an offline backup, brings the current containers back up, builds the new image and recreates the services. For major changes, test with a restored backup before upgrading your primary VM. Reinstall the developer CLI from the updated server and run `pierkit check` in each app. Use `npm install --global --ignore-scripts https://console.apps.example.com/pierkit.tgz`.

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
