# Working on Pierkit

This repository implements the hosting platform and the CLI. For apps built with Pierkit, read `templates/AGENTS.md` and `docs/sdk.md`. Generated app instructions are copied into each scaffold and served from `/agents.md`.

- Use Node 24.16 or newer. Install with `npm ci --ignore-scripts`. Run `npm test` for type checking, bundles, CLI and host tests. Run `npm run test:browser` after building with Chromium available as `CHROME_BIN`. `npm run package` builds the tarball that a real server distributes.
- Edit TypeScript, templates, documentation and build inputs. `dist/` and `node_modules/` are generated. Keep SDK types, runtime enforcement, examples and tests consistent.
- The gateway validates the hostname, origin, session, app and permissions. Keep the management API on the console. Validate again after any wait for the per-app queue. Assume browser and worker messages are untrusted.
- Only the restricted worker may evaluate an application bundle. Give it no direct access to the filesystem, environment, subprocesses, installation keys or host network. Keep writes transactional and schema changes recoverable.
- Leave the VM installer idempotent and retain a recovery path on upgrade. Use a disposable VM to exercise server administration. Avoid production endpoints, credentials and data during tests.
- Never commit secrets, local databases, generated credentials or backup archives. Keep examples on reserved domains. Run `npm run format` before submitting changes.
