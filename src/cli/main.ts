#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { Command, CommanderError, Option } from "commander";
import { digest } from "../runtime/crypto.js";
import { archive, secretName } from "../runtime/artifact.js";
import { ensure, parse, Problem } from "../runtime/validation.js";
import { normalizePolicy, type Policy } from "../host/config.js";
import { atomic, compile, config, project, readEnv, sources, typecheck, version } from "./compiler.js";
import {
  clearProfile,
  origin,
  profile,
  Remote,
  saveProfile,
  type HostedApp,
  type Who,
} from "./remote.js";
import { guide } from "./guide.js";
import { scaffold, templates } from "./scaffold.js";
import { watchProject } from "./watch.js";

const dir = process.cwd();
const json = process.argv.slice(2).includes("--json");
const output = (data: unknown, text?: string) =>
  console.log(!json && text !== undefined ? text : JSON.stringify(data, null, json ? 0 : 2));
const remote = (local = false) => new Remote(profile(local));
const appPath = (r: Remote, ref?: string, local = false) => r.app(ref, local);
const cli = new Command()
  .name("pierkit")
  .version(version)
  .description("Build and host full-stack apps on your own server.")
  .option("--json", "emit machine-readable output")
  .showHelpAfterError()
  .showSuggestionAfterError()
  .exitOverride();
if (json) cli.configureOutput({ writeErr: () => {} });
function confirm(yes?: boolean) {
  ensure(yes, "This action requires --yes.");
}
function checkMode(options: {
  allow?: string;
  public?: boolean;
  signedIn?: boolean;
}): Policy | undefined {
  ensure(
    [options.allow !== undefined, options.public, options.signedIn].filter(Boolean).length <= 1,
    "Choose exactly one access mode.",
  );
  if (options.allow !== undefined)
    return normalizePolicy({ mode: "private", allow: options.allow.split(",").map((v) => v.trim()) });
  if (options.public) return { mode: "public", allow: [] };
  if (options.signedIn) return { mode: "signed", allow: [] };
}
function mode(command: Command) {
  return command
    .option("--allow <emails>", "replace the allowlist with comma-separated addresses or @domains")
    .option("--public", "allow guest access")
    .option("--signed-in", "allow any verified email");
}
function inspect(command: Command) {
  return command.option("--local", "target the running dev server");
}
function stdin() {
  ensure(!process.stdin.isTTY, "Pipe the value over standard input.");
  return readFileSync(0, "utf8").replace(/\r?\n$/, "");
}
function onlySegment(key: string) {
  ensure(/^[\w-]+$/.test(key), "Invalid identifier.");
  return key;
}

cli
  .command("login <url>")
  .description("Sign in to the console using an email code or a token")
  .option("--email <address>")
  .option("--token-stdin", "read a token from stdin")
  .option("--request", "send a code and exit")
  .option("--code <code>", "complete a previous request")
  .action(async (url: string, opts) => {
    url = origin(url);
    const agent = new Remote({ url, token: "" });
    let token: string;
    if (opts.tokenStdin) token = stdin().trim();
    else {
      let terminal: ReturnType<typeof createInterface> | undefined;
      try {
        const ask = async (label: string) => {
          ensure(process.stdin.isTTY, "Use --email and --request followed by --code, or --token-stdin.");
          terminal ??= createInterface({ input: process.stdin, output: process.stderr });
          return (await terminal.question(label + " ")).trim();
        };
        const email = opts.email || (await ask("Admin email"));
        if (!opts.code) {
          await agent.api("/_pk/code", "POST", { email, cli: true });
          if (opts.request)
            return output(
              { requested: true },
              "Check your inbox, then sign in with --email and --code.",
            );
        }
        const code = opts.code || (await ask("Six-digit email code"));
        token = (await agent.api<{ token: string }>("/_pk/verify", "POST", { email, cli: true, code }))
          .token;
      } finally {
        terminal?.close();
      }
    }
    const who = await new Remote({ url, token }).api<Who>("me");
    saveProfile({ url, token });
    output({ url, ...who }, `Signed in to ${url} as ${who.actor.owner} (${who.actor.role}).`);
  });
cli
  .command("whoami")
  .description("Inspect the current credential")
  .action(async () => output(await remote().api("me")));
cli
  .command("logout")
  .description("Revoke the saved login and remove local credentials")
  .action(async () => {
    ensure(!process.env.PIERKIT_TOKEN, "Unset PIERKIT_TOKEN before logging out of a saved profile.");
    try {
      await remote().api("logout", "POST", {});
    } catch (e) {
      if (!(e instanceof Problem && e.status === 401)) throw e;
    }
    clearProfile();
    output({ ok: true }, "Signed out.");
  });

for (const name of ["new", "init"]) {
  const cmd = cli
    .command(name === "new" ? "new <directory>" : "init")
    .description(name === "new" ? "Create an app directory" : "Create an app in this directory")
    .addOption(new Option("--template <template>").choices([...templates]).default("board"))
    .option("--name <name>", "DNS label for the app")
    .option("--no-git", "skip Git initialization");
  cmd.action((...args) => {
    const opts = cmd.opts();
    const path = name === "new" ? args[0] : dir;
    const result = scaffold(path, opts.template, opts.git, opts.name);
    output(
      result,
      `Created ${result.name} in ${result.directory}\nRead AGENTS.md, then run pierkit dev from the app directory.`,
    );
  });
}
cli
  .command("mcp")
  .description("Run the Pierkit MCP server over standard input and output")
  .option("--project <path>", "allow checking and deploying this trusted local project")
  .option("--read-only", "expose inspection tools only")
  .action(async (opts) => (await import("./mcp.js")).serveMcp(remote(), opts));
cli
  .command("dev")
  .description("Run on loopback with live reload and persistent test data")
  .option("-p, --port <port>", "loopback port", "3000")
  .option("--as <name>", "default identity", "alice")
  .action(async (opts) => (await import("./dev.js")).dev(dir, Number(opts.port), opts.as));
cli
  .command("call <kind> <handler> [args]")
  .description("Invoke a query, mutation or action on the running local dev server")
  .option("--as <identity>", "use a named test user or guest:name")
  .action(async (kind, name, value, opts) => {
    ensure(["query", "mutation", "action"].includes(kind), "Use query, mutation or action.");
    const group = kind === "query" ? "queries" : kind + "s";
    const local = profile(true);
    const args = value === "-" ? stdin() : value || "{}";
    const data = JSON.parse(args);
    const response = await fetch(local.url + "/_pk/" + group + "/" + onlySegment(name), {
      method: "POST",
      body: JSON.stringify(data),
      redirect: "error",
      signal: AbortSignal.timeout(35000),
      headers: {
        "X-Pierkit": "1",
        "Content-Type": "application/json",
        ...(opts.as ? { "X-Pierkit-Dev": opts.as } : {}),
      },
    });
    const body = (await response.json()) as { value: unknown; error?: string };
    ensure(response.ok, body.error || "Local invocation failed.", response.status);
    output(body.value);
  });
cli
  .command("docs [topic]")
  .description("Read the offline SDK guide. Use 'docs topics' to list sections.")
  .action((topic?: string) => {
    const result = guide(topic);
    if (result.topics) return output({ topics: result.topics }, result.headings.join("\n"));
    const docs = result.docs;
    output({ docs }, docs);
  });
async function build(check: boolean) {
  if (check) typecheck(dir);
  else config(dir);
  const artifact = await compile(dir);
  const { prepare } = await import("../runtime/engine.js");
  const { worker, manifest } = await prepare(artifact.server, (_level, message) => {
    if (!json) console.error(message);
  });
  worker.close();
  return { artifact, manifest };
}
cli
  .command("check")
  .description("Type-check and validate the server contract")
  .action(async () => {
    const { manifest } = await build(true);
    output({ ok: true, manifest }, `✓ ${manifest.name} · types, bundles and backend contract verified`);
  });
cli
  .command("build")
  .description("Write a deployable artifact without secrets")
  .option("--out <file>", "artifact path", ".pierkit/app.json")
  .action(async (opts) => {
    const { artifact } = await build(true);
    atomic(resolve(opts.out), JSON.stringify(artifact));
    output({ file: opts.out }, `Built ${opts.out}`);
  });
const dropTable = (item: string, obj: Record<string, number>) => {
  const [name, count, extra] = item.split("=");
  ensure(!extra && /^[a-zA-Z]\w*$/.test(name) && /^\d+$/.test(count), "Use --drop-table NAME=COUNT.");
  return { ...obj, [name]: Number(count) };
};
for (const preview of [false, true]) {
  const publish = preview
    ? cli
        .command("preview")
        .description("Publish an isolated temporary copy with an empty database")
        .option("--name <name>", "choose a new subdomain instead of generating one")
        .option("--hours <hours>", "expire after 1–168 hours", "24")
    : cli
        .command("deploy")
        .description("Check, build and publish a new version")
        .option(
          "--drop-table <name=count>",
          "confirm deletion of this exact table and row count",
          dropTable,
          {},
        )
        .option("--expect <version>", "fail if a newer release is live")
        .option("--expires-in <hours>", "make a new app temporary for 1–168 hours");
  mode(publish)
    .option("--watch", "keep publishing checked edits to this same app until stopped")
    .option("--save-source", "save a private archive of editable app sources")
    .option("--env-file <path>", "merge these keys into hosted secrets")
    .action(async (opts) => {
      let cfg = project(dir);
      const r = remote();
      ensure(
        !cfg.server || cfg.server === r.url,
        "This project is bound to another server. No credentials were sent.",
      );
      const policy = checkMode(opts);
      const name = preview
        ? opts.name || cfg.name.slice(0, 34).replace(/-+$/, "") + "-p-" + randomBytes(5).toString("hex")
        : cfg.name;
      const expiresIn = preview
        ? Number(opts.hours)
        : opts.expiresIn !== undefined
          ? Number(opts.expiresIn)
          : undefined;
      if (expiresIn !== undefined) {
        ensure(
          Number.isInteger(expiresIn) && expiresIn >= 1 && expiresIn <= 168,
          "Use a whole number of hours from 1 through 168.",
        );
        ensure(preview || !cfg.id, "Use pierkit preview to make a temporary copy of an existing app.");
      }
      let live: HostedApp | undefined;
      let published: string | undefined;
      const checkBinding = () => {
        const current = project(dir);
        ensure(
          current.name === cfg.name && current.id === cfg.id && current.server === cfg.server,
          "Project binding changed. Restart the watcher in the intended project.",
          409,
        );
        return current;
      };
      const publishBuild = async (superseded: () => boolean) => {
        if (opts.watch) checkBinding();
        const { artifact, manifest } = await build(true);
        if (superseded()) return;
        if (opts.watch) checkBinding();
        if (!live)
          ensure(
            !(opts.public && manifest.requireSignIn),
            "The app requires sign-in. Use --signed-in or --allow.",
          );
        const source = opts.saveSource ? sources(dir) : undefined;
        const fingerprint = opts.watch ? digest(JSON.stringify({ artifact, source })) : undefined;
        if (live && fingerprint === published) return;
        // Only the initial publish can change access, write secrets or authorize
        // a destructive migration. Each following deploy must replace our own release.
        const result = await r.api<HostedApp>("deploy", "POST", {
          name,
          id: live?.id ?? (preview ? undefined : cfg.id),
          expected: live?.version ?? opts.expect,
          artifact,
          source,
          ...(!live && {
            policy,
            env: opts.envFile ? readEnv(resolve(opts.envFile)) : undefined,
            drop: opts.dropTable,
            expiresIn,
          }),
        });
        if (!live && !preview && (!cfg.id || !cfg.server)) {
          cfg = { ...(opts.watch ? checkBinding() : cfg), id: result.id, server: r.url };
          atomic(join(dir, "pierkit.json"), JSON.stringify(cfg, null, 2) + "\n", 0o644);
        }
        const expiry = result.expiresAt
          ? `\nArchives at ${new Date(result.expiresAt).toISOString()}. Keep it with pierkit claim ${result.slug}.`
          : "";
        const watching = opts.watch && !live ? "\nWatching for changes. Press Ctrl+C to stop." : "";
        output(
          result,
          `✓ ${result.title} · ${result.version} · ${result.policy.mode}\n${result.url}${expiry}${watching}`,
        );
        live = result;
        published = fingerprint;
      };
      if (!opts.watch) return publishBuild(() => false);
      await watchProject(dir, false, async (superseded) => {
        try {
          await publishBuild(superseded);
        } catch (error) {
          if (!live || (error instanceof Problem && [401, 403, 404, 409, 410].includes(error.status)))
            throw error;
          const message = (error as Error).message;
          console.error(
            json
              ? JSON.stringify({ error: message, watching: true })
              : "Update failed. Watching for the next edit.\n" + message,
          );
        }
      });
    });
}
cli
  .command("list")
  .alias("ls")
  .description("List accessible apps")
  .action(async () => {
    const rows = await remote().api<HostedApp[]>("apps");
    output(
      rows,
      rows.map((a) => [a.slug, a.status, a.policy.mode, a.url].join("\t")).join("\n") ||
        "No apps yet. Run pierkit new my-app.",
    );
  });
for (const name of ["inspect", "logs", "history"]) {
  inspect(
    cli.command(name + " [app]").description(`Read app ${name === "inspect" ? "details" : name}`),
  ).action(async (ref, opts) => {
    const r = remote(opts.local);
    output(await r.api(appPath(r, ref, opts.local) + (name === "inspect" ? "" : "/" + name)));
  });
}
cli
  .command("rollback <version> [app]")
  .description("Deploy a previous version against the current data")
  .action(async (version, ref) => {
    const r = remote();
    output(await r.api(r.app(ref) + "/rollback", "POST", { version }));
  });
for (const action of ["archive", "restore", "terminate", "claim"]) {
  const cmd = cli
    .command(action + " [app]")
    .description(
      action === "terminate"
        ? "Permanently retire the app and retain its data"
        : action === "claim"
          ? "Keep a preview and its data permanently"
          : action + " an app",
    );
  if (action === "terminate") cmd.option("--yes", "confirm permanent retirement");
  cmd.action(async (ref, opts) => {
    if (action === "terminate") confirm(opts.yes);
    const r = remote();
    output(await r.api(r.app(ref) + "/lifecycle", "POST", { action }));
  });
}
mode(cli.command("access [app]").description("Show or replace app access settings")).action(
  async (ref, opts) => {
    const policy = checkMode(opts);
    const r = remote();
    output(
      await r.api(r.app(ref) + "/access", policy ? "POST" : "GET", policy ? { policy } : undefined),
    );
  },
);

const users = cli.command("users").description("Manage sign-ins and access requests");
users.command("list [app]").action(async (ref) => {
  const r = remote();
  output(await r.api(r.app(ref) + "/users"));
});
for (const action of ["approve", "deny", "remove", "revoke"]) {
  users
    .command(action + " <email> [app]")
    .description(action === "revoke" ? "End this user's sessions" : action + " this email")
    .action(async (email, ref) => {
      const r = remote();
      output(await r.api(r.app(ref) + "/users", "POST", { email, action }));
    });
}
const tokens = cli.command("token").description("Issue and revoke agent credentials");
tokens.command("list").action(async () => output(await remote().api("tokens")));
tokens
  .command("create <name>")
  .description("Create a builder token, an app token (--app), or a full administrator credential")
  .option("--app <app>", "restrict the token to this app")
  .option("--admin", "full operator access")
  .option("--tools-only", "run only published tools as your account, requires --app")
  .option("--read-only", "inspect one app including its data and logs, requires --app")
  .option("--days <days>", "expiry in days", "90")
  .action(async (name, opts) => {
    ensure(!(opts.admin && opts.app), "Choose one token scope.");
    ensure(
      !opts.toolsOnly || (opts.app && !opts.readOnly),
      "Use --tools-only with --app and without --read-only.",
    );
    ensure(!opts.readOnly || opts.app, "Use --read-only with --app.");
    output(
      await remote().api("tokens", "POST", {
        name,
        role: opts.admin
          ? "admin"
          : opts.toolsOnly
            ? "tools"
            : opts.readOnly
              ? "viewer"
              : opts.app
                ? "app"
                : "builder",
        app: opts.app,
        days: Number(opts.days),
      }),
    );
  });
tokens
  .command("revoke <id>")
  .action(async (id) => output(await remote().api("tokens/" + onlySegment(id), "DELETE")));

const env = cli.command("env").description("Manage encrypted server-only values");
env.command("list [app]").action(async (ref) => {
  const r = remote();
  output(await r.api(r.app(ref) + "/env"));
});
env
  .command("push [app]")
  .option("--file <file>", "merge env file", ".env.server")
  .action(async (ref, opts) => {
    const r = remote();
    output(await r.api(r.app(ref) + "/env", "POST", { set: readEnv(resolve(opts.file)) }));
  });
env
  .command("set <key> [app]")
  .description("Read the secret from stdin")
  .action(async (key, ref) => {
    const r = remote();
    output(await r.api(r.app(ref) + "/env", "POST", { set: { [parse(secretName, key)]: stdin() } }));
  });
env.command("unset <key> [app]").action(async (key, ref) => {
  const r = remote();
  output(await r.api(r.app(ref) + "/env", "POST", { unset: [key] }));
});

const db = cli.command("db").description("Inspect records or download a consistent SQLite snapshot");
inspect(db.command("list [app]")).action(async (ref, opts) => {
  const r = remote(opts.local);
  output(await r.api(r.app(ref, opts.local) + "/db/tables"));
});
inspect(db.command("dump [app]"))
  .option("--table <table>")
  .option("--limit <limit>")
  .option("--offset <offset>")
  .action(async (ref, opts) => {
    const r = remote(opts.local);
    const params = new URLSearchParams();
    for (const k of ["table", "limit", "offset"]) if (opts[k]) params.set(k, opts[k]);
    output(await r.api(r.app(ref, opts.local) + "/db/rows?" + params));
  });
inspect(db.command("export [app]"))
  .requiredOption("--out <file>")
  .action(async (ref, opts) => {
    const r = remote(opts.local);
    output(await r.download(r.app(ref, opts.local) + "/db/export", resolve(opts.out)));
  });
const storage = cli.command("storage").description("Inspect, upload, download and moderate files");
inspect(storage.command("list [app]"))
  .option("--offset <number>", "skip files", "0")
  .action(async (ref, opts) => {
    const r = remote(opts.local);
    output(await r.api(r.app(ref, opts.local) + "/files?offset=" + Number(opts.offset)));
  });
inspect(storage.command("put <file> [app]"))
  .option("--shared")
  .option("--type <mime>", "media type", "application/octet-stream")
  .action(async (file, ref, opts) => {
    const r = remote(opts.local);
    const { basename } = await import("node:path");
    const params = new URLSearchParams({
      name: basename(file),
      visibility: opts.shared ? "shared" : "private",
    });
    output(
      await (
        await r.request(
          r.app(ref, opts.local) + "/files?" + params,
          "POST",
          readFileSync(file),
          opts.type,
        )
      ).json(),
    );
  });
inspect(storage.command("get <key> [app]"))
  .requiredOption("--out <file>")
  .action(async (key, ref, opts) => {
    const r = remote(opts.local);
    output(await r.download(r.app(ref, opts.local) + "/files/" + onlySegment(key), resolve(opts.out)));
  });
inspect(storage.command("delete <key> [app]"))
  .option("--yes")
  .action(async (key, ref, opts) => {
    confirm(opts.yes);
    const r = remote(opts.local);
    output(await r.api(r.app(ref, opts.local) + "/files/" + onlySegment(key), "DELETE"));
  });
const domains = cli.command("domains").description("Manage custom DNS aliases");
domains.command("list [app]").action(async (ref) => {
  const r = remote();
  output(await r.api(r.app(ref) + "/domains"));
});
for (const [action, method] of Object.entries({ add: "POST", status: "PUT", remove: "DELETE" })) {
  domains.command(action + " <hostname> [app]").action(async (host, ref) => {
    const r = remote();
    output(await r.api(r.app(ref) + "/domains/" + encodeURIComponent(host), method, {}));
  });
}
const source = cli.command("source").description("Preview or remove saved editable sources");
source.command("files").action(() => output(Object.keys(sources(dir))));
source
  .command("delete [app]")
  .option("--yes")
  .action(async (ref, opts) => {
    confirm(opts.yes);
    const r = remote();
    output(await r.api(r.app(ref) + "/source", "DELETE"));
  });
cli
  .command("clone <app> [directory]")
  .description("Recover saved source into a new directory")
  .option("--allow-stale")
  .option("--no-git")
  .action(async (ref, path, opts) => {
    const r = remote();
    const result = await r.api<{ app: HostedApp; archive: unknown; version: string }>(
      r.app(ref) + "/source" + (opts.allowStale ? "?stale=1" : ""),
    );
    const cfg = { name: result.app.slug, id: result.app.id, server: r.url };
    const directory = path || onlySegment(cfg.name);
    ensure(!existsSync(directory), "Choose a new directory.");
    const files = parse(archive, result.archive);
    output({
      ...scaffold(directory, "blank", opts.git, undefined, { archive: files, project: cfg }),
      version: result.version,
    });
  });
try {
  await cli.parseAsync();
} catch (err) {
  if (err instanceof CommanderError) {
    if (err.exitCode !== 0 && json)
      console.error(JSON.stringify({ error: err.message, code: err.code }));
    process.exitCode = err.exitCode;
  } else {
    const message = err instanceof Error ? err.message : String(err);
    const hint =
      err instanceof TypeError && message === "fetch failed"
        ? "Check your console URL, DNS and TLS trust."
        : "";
    console.error(
      json
        ? JSON.stringify({ error: message, code: err instanceof Problem ? err.code : "cli_error", hint })
        : [message, hint].filter(Boolean).join("\n"),
    );
    process.exitCode = 1;
  }
}
