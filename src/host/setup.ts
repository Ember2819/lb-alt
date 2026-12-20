import { readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { random } from "../runtime/crypto.js";
import { ensure, parse } from "../runtime/validation.js";
import { loadSettings, readSettings, settings, type Settings } from "./config.js";
import { checkProvider } from "./mail.js";
import { Store } from "./store.js";
import { prepare } from "../runtime/engine.js";

const file = process.env.PIERKIT_CONFIG || "/settings/host.json";
async function wizard(existing?: Settings) {
  let hidden = false;
  const out = new Writable({
    write(chunk, _encoding, done) {
      if (!hidden) process.stdout.write(chunk);
      done();
    },
  });
  const terminal = createInterface({ input: process.stdin, output: out, terminal: true });
  terminal.on("SIGINT", () => {
    terminal.close();
    process.exit(130);
  });
  const ask = async (label: string, defaultValue = "", secret = false) => {
    process.stdout.write(label + (defaultValue ? ` [${defaultValue}]` : "") + "  ");
    hidden = secret;
    const result = await terminal.question("");
    hidden = false;
    if (secret) process.stdout.write("\n");
    return (secret ? result : result.trim()) || defaultValue;
  };
  try {
    const defaults = existing
      ? { ...existing, workos: undefined, resend: undefined, smtp: undefined }
      : undefined;
    if (!existing)
      console.log(
        "\nPierkit  /  Server setup\n\nPoint *.apps.example.com to the VM, then enter apps.example.com.\nFor apps directly under your main domain, enter example.com.\n",
      );
    const domain = existing?.domain ?? (await ask("App domain"));
    const admins = existing?.admins ?? [await ask("Administrator email")];
    if (!existing)
      console.log(
        "\nChoose public for automatic certificates, internal for a private CA,\nor external if an existing HTTPS proxy runs on this machine.",
      );
    const tls = existing?.tls ?? (await ask("TLS mode", "public"));
    const common = defaults ?? { domain, admins, tls };
    console.log(
      "\nEmail sign-in\n  1  WorkOS Magic Auth · hosted codes, no mail server or sending domain required\n  2  Resend · send from your verified domain using an API key\n  3  SMTP · use an existing relay\n",
    );
    const choice = (await ask("Provider", "1")).toLowerCase();
    if (choice === "1" || choice === "workos") {
      console.log(
        "\nOpen https://dashboard.workos.com, enable Magic Auth and allow sign-ups.\nUse the client ID and secret API key from the same environment.",
      );
      const clientId = await ask("WorkOS client ID (client_…)");
      const apiKey = await ask("WorkOS secret API key (sk_…, hidden)", "", true);
      return { ...common, workos: { clientId, apiKey } };
    }
    if (choice === "2" || choice === "resend") {
      console.log(
        "\nVerify one sending domain at https://resend.com/domains and create a sending-only key.",
      );
      const from = await ask("Verified sender address");
      const apiKey = await ask("Resend API key (re_…, hidden)", "", true);
      return { ...common, resend: { apiKey, from } };
    }
    ensure(choice === "3" || choice === "smtp", "Choose 1, 2 or 3.");
    console.log("\nPort 465 uses TLS, other ports require STARTTLS.");
    const host = await ask("SMTP hostname");
    const port = Number(await ask("SMTP port", "587"));
    const user = await ask("SMTP username (empty for no authentication)");
    const password = user ? await ask("SMTP password (hidden)", "", true) : undefined;
    const from = await ask("Sender address", "pierkit@" + domain);
    return { ...common, smtp: { host, port, user: user || undefined, password, from } };
  } finally {
    terminal.close();
  }
}
async function main() {
  const action = process.argv[2];
  if (action === "create" || action === "import") {
    const raw: Record<string, unknown> = action === "import" ? readSettings(0) : await wizard();
    const config = parse(settings, { ...raw, key: raw.key ?? random() });
    writeFileSync(file, JSON.stringify(config, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    console.log("Server configuration saved.");
    return;
  }
  const config = loadSettings(file);
  if (action === "print") console.log(config.domain, config.tls, config.admins[0]);
  else if (action === "email") {
    const next = parse(settings, await wizard(config));
    console.info(await checkProvider(next));
    writeFileSync("/new/host.json", JSON.stringify(next, null, 2) + "\n", { mode: 0o400, flag: "wx" });
  } else if (action === "verify") console.info(await checkProvider(config));
  else if (action === "doctor") {
    const db = new Store(process.env.PIERKIT_DATA || "/data", config);
    ensure(
      db.db.prepare("PRAGMA quick_check").get()!.quick_check === "ok",
      "Control database failed its integrity check.",
    );
    const sample = JSON.parse(readFileSync(new URL("./starters/blank.json", import.meta.url), "utf8"));
    const { worker } = await prepare(sample.artifact.server, () => {});
    worker.close();
    console.info(`Control database and worker OK. ${db.apps().length} apps registered.`);
    db.db.close();
    console.info(await checkProvider(config));
  } else if (action === "token") {
    const name = process.argv[3] || "Server builder";
    ensure(name.length <= 70, "Maximum token name length is 70.");
    const db = new Store(process.env.PIERKIT_DATA || "/data", config);
    const info = db.token(config.admins[0], "builder", name, null, 90);
    console.log(info.token);
    db.db.close();
  } else throw new Error("Unknown setup action.");
}
try {
  await main();
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
}
