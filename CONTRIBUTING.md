# Contributing

Pierkit is a self-hosted platform for teams that build small applications with code and agents. Changes that simplify the first install, keep deployments reversible and improve error messages are especially useful. Report vulnerabilities through the [security policy](SECURITY.md).

## Work locally

Use Node 24.16+ with npm. Chromium or Google Chrome is needed for browser tests. A Linux VM with Docker Engine and Compose is needed only for server installation tests.

```sh
npm ci --ignore-scripts
npm run check
npm test
npm run test:browser
npm run package
npm run test:package
```

Set `CHROME_BIN` to an absolute Chromium executable if it is outside the standard Linux paths. Browser tests use a temporary directory, loopback-only listeners, test DNS mapping and a captured mailbox. Set `PIERKIT_SCREENSHOTS` to a temporary output directory to inspect the UI. The package test installs from the locally built archive into a disposable folder and checks every starter. Tests use real SQLite and Deno subprocesses. They require no live provider keys.

To work on the CLI itself, build once with `npm run build` and run `node /absolute/path/to/dist/cli/main.js new test-app --no-git` from a temporary directory outside this checkout. Keep test credentials, databases, certificates, backups and provider secrets outside the repository. Never run the root installer on your workstation as part of an ordinary SDK change.

## Code layout

- `src/sdk` defines the developer-facing app API, protocol, Preact hooks and router.
- `src/runtime` checks app artifacts and worker messages, runs permission-restricted backends, and handles SQLite, schema upgrades and outbound HTTP.
- `src/host` routes hostnames, maintains credentials and deployments, and serves application and management requests.
- `src/cli` owns project setup, compiler, local server and remote commands.
- `src/ui` contains the web console and sign-in interface. Keep fonts and icons local. Check keyboard, dark mode, narrow screens and reduced motion.
- `templates` includes the starter applications and agent guide. `scripts` builds the shipped assets, starters and npm archive.
- `install.sh`, `pierkit`, `compose.yaml` and `deploy/` implement Linux installation and recovery. Exercise those changes on a disposable VM.

## Before opening a pull request

Add a regression test for behavior changes. Document API, credential and migration implications. Run `npm run format` and review `git diff --check`. Shell changes should pass `shellcheck install.sh pierkit`. Keep CI free of production secrets. Describe what a user can do after the change, how you tested it and any follow-up needed for existing installations.

Code is distributed under the [MIT license](LICENSE). The build includes third-party notices for Preact, Tailwind, Lucide and the Geist fonts in `dist/ui/notices.txt`.
