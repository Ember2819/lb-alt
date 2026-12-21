import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { chromium } from "playwright-core";
import { watchCli, fixture } from "../fixture.mjs";
import { scaffold } from "../../dist/cli/scaffold.js";

const executablePath =
  process.env.CHROME_BIN || ["/usr/bin/chromium", "/usr/bin/google-chrome"].find(existsSync);

const launch = () =>
  chromium.launch({
    executablePath,
    headless: true,
    chromiumSandbox: !process.env.CI,
    args: ["--no-proxy-server", "--host-resolver-rules=MAP *.apps.test 127.0.0.1, EXCLUDE localhost"],
  });

test(
  "watched deploys hot-swap CSS, recover from bad edits and respect a competing release",
  { timeout: 60000 },
  async (t) => {
    const kit = await fixture(t);
    const cwd = join(kit.dir, "sample");
    scaffold(cwd, "blank", false);
    const entry = join(cwd, "client/index.tsx");
    const css = join(cwd, "client/app.css");
    const client =
      'import "./app.css";\n' +
      readFileSync(entry, "utf8").replace("{hello &&", '<input aria-label="Draft" />{hello &&');
    writeFileSync(entry, client);
    writeFileSync(css, "h1 { color: red; }");
    const browser = await launch();
    const watcher = await watchCli(t, kit, cwd, "deploy", "--public");
    try {
      const first = await watcher.result();
      const page = await browser.newPage();
      page.setDefaultTimeout(8000);
      const url = first.url + "/details?q=1#section";
      await page.goto(url);
      await page.getByText("Hello, guest").waitFor();
      const draft = page.getByLabel("Draft");
      await draft.fill("Keep this draft");
      writeFileSync(entry, client + "\nconst broken: string = 12;");
      assert.match((await watcher.error()).error, /not assignable/);
      assert.equal(kit.gateway.store.app(first.id).version, first.version);
      writeFileSync(entry, client);
      writeFileSync(css, "h1 { color: blue; }");
      const second = await watcher.result();
      assert.equal(second.id, first.id);
      await page.waitForFunction(
        () => getComputedStyle(document.querySelector("h1")).color === "rgb(0, 0, 255)",
      );
      assert.equal(await draft.inputValue(), "Keep this draft");
      assert.equal(await page.locator('link[rel="stylesheet"]').count(), 1);
      writeFileSync(entry, client.replace("Hello,", "Welcome,"));
      const third = await watcher.result();
      await page.getByText("Welcome, guest").waitFor();
      assert.equal(page.url(), url);
      assert.equal(kit.gateway.store.history(first.id).length, 3);
      writeFileSync(entry, client + '\nthrow new Error("Client initialization failed");');
      await watcher.result();
      await page.getByText("Client initialization failed").waitFor();
      const rollback = await kit.manage("apps/sample/rollback", { data: { version: first.version } });
      assert.equal(rollback.status, 200);
      await page.getByText("Hello, guest").waitFor();
      writeFileSync(entry, client.replace("Hello,", "Unexpected,"));
      assert.match((await watcher.error()).error, /Another version is live/);
      assert.equal(await watcher.status, 1);
      assert.notEqual(third.version, rollback.body.version);
      assert.equal(kit.gateway.store.app(first.id).version, rollback.body.version);
    } finally {
      await watcher.stop();
      await browser.close();
    }
  },
);

test(
  "a tab catches a deploy during startup and missed events after a disconnect",
  { timeout: 30000 },
  async (t) => {
    const kit = await fixture(t);
    const app = await kit.starter("live", "blank", { mode: "public", allow: [] });
    const { artifact } = kit.gateway.store.release(app);
    async function greeting(word) {
      const result = await kit.manage("deploy", {
        data: {
          name: app.slug,
          id: app.id,
          artifact: {
            ...artifact,
            server: artifact.server.replace('auth.email ?? "guest"', 'auth.email ?? "' + word + '"'),
          },
        },
      });
      assert.equal(result.status, 201);
    }
    const browser = await launch();
    try {
      const page = await browser.newPage();
      page.setDefaultTimeout(6000);
      await page.addInitScript(() => {
        window.EventSource = undefined;
      });
      await page.clock.install();
      // Hold the very first script until the HTML is stale.
      await page.route(
        "**/_pk/client.js?*",
        async (route) => {
          await greeting("second");
          await route.continue();
        },
        { times: 1 },
      );
      await page.goto(app.url, { waitUntil: "commit" });
      await page.getByText("Hello, second").waitFor();
      await greeting("third");
      await page.clock.fastForward(16000);
      await page.getByText("Hello, third").waitFor();
      await greeting("fourth");
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      await page.getByText("Hello, fourth").waitFor();
    } finally {
      await browser.close();
    }
  },
);
