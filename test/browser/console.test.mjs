import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
import { consoleHost, fixture, owner } from "../fixture.mjs";
const screenshot = async (page, name) => {
  if (process.env.PIERKIT_SCREENSHOTS) {
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({
      path: process.env.PIERKIT_SCREENSHOTS + "/" + name + ".png",
      fullPage: true,
      animations: "disabled",
    });
  }
};
const screenFits = async (page) => {
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    true,
    "page overflow at " + page.url(),
  );
};
const executablePath =
  process.env.CHROME_BIN || ["/usr/bin/chromium", "/usr/bin/google-chrome"].find(existsSync);
test(
  "operator creates an app, signs in, works in two tabs, and manages access on mobile",
  { timeout: 60000 },
  async (t) => {
    const kit = await fixture(t);
    const browser = await chromium.launch({
      executablePath,
      headless: true,
      chromiumSandbox: !process.env.CI,
      args: ["--no-proxy-server", "--host-resolver-rules=MAP *.apps.test 127.0.0.1, EXCLUDE localhost"],
    });
    t.after(() => browser.close());
    const context = await browser.newContext({ viewport: { width: 1366, height: 876 } });
    const errors = [];
    context.on("page", (page) => {
      page.setDefaultTimeout(6000);
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("console", (msg) => {
        if (msg.type() === "error") console.error("browser", msg.text().slice(0, 400));
      });
    });
    const page = await context.newPage();
    const button = (name, p = page) => p.getByRole("button", { name, exact: true });
    async function signIn(p, host) {
      await p.goto(kit.url(host));
      await p.getByLabel("Email address").fill(owner);
      await p.evaluate(() => document.fonts.ready);
      await screenshot(p, host === consoleHost ? "login" : "login-app");
      await button("Email me a code", p).click();
      await p.getByLabel("Sign-in code").waitFor();
      const code = kit.mail.findLast((m) => m.host === host && m.to === owner).code;
      await p.getByLabel("Sign-in code").fill(code);
      await button("Sign in", p).click();
      await p.waitForURL(kit.url(host) + "/");
    }
    try {
      await signIn(page, consoleHost);
      await button("New app").waitFor();
      await page.evaluate(() => document.fonts.ready);
      await screenshot(page, "home");
      await button("New app").click();
      await page.getByLabel("Subdomain", { exact: true }).fill("requests");
      await page.getByLabel("Availability").selectOption("24");
      await screenshot(page, "new-app");
      await button("Deploy app").click();
      await page.getByText("Current deployment").waitFor();
      await button("Keep permanently").click();
      await button("Keep permanently").waitFor({ state: "detached" });
      await screenshot(page, "detail");
      const p = await context.newPage();
      const host = "requests.apps.test";
      await signIn(p, host);
      await p.getByText("Your inbox is clear").waitFor();
      const second = await context.newPage();
      await second.goto(kit.url(host));
      await second.getByText("Your inbox is clear").waitFor();
      await p.getByLabel("New request").fill("Print badges for Friday");
      await button("+ Add request", p).click();
      await second.getByText("Print badges for Friday").waitFor();
      await second.getByLabel("Status of Print badges for Friday").selectOption("In progress");
      await p.waitForSelector('select[data-stage="In progress"]');
      await screenshot(p, "inbox");
      await page.getByRole("link", { name: "Database", exact: true }).click();
      await page.getByText("Print badges for Friday").waitFor();
      await screenshot(page, "data");
      await page.getByRole("link", { name: "Access", exact: true }).click();
      await page.getByText("Users and access requests").waitFor();
      await screenshot(page, "access");
      await page.setViewportSize({ width: 375, height: 812 });
      await screenFits(page);
      await screenshot(page, "phone-access");
      await p.setViewportSize({ width: 360, height: 800 });
      await screenFits(p);
      await screenshot(p, "phone-inbox");
      await page.getByLabel("Allowed emails and domains").fill("other@example.com");
      await button("Save access").click();
      await p.getByLabel("Email address").waitFor();
      await screenFits(p);
      await screenshot(p, "phone-login");
      await button("Open navigation").click();
      await page.locator(".sidebar").getByText("Applications").click();
      await page.getByText("Team inbox", { exact: true }).waitFor();
      await screenFits(page);
      await screenshot(page, "phone-catalog");
      await page.setViewportSize({ width: 1366, height: 876 });
      await screenshot(page, "catalog");
      await page.getByRole("link", { name: "Agent tokens" }).click();
      await button("Create token").click();
      await page.getByLabel("Token name").fill("Build bot");
      await page.getByRole("dialog").getByRole("button", { name: "Create token" }).click();
      await page.getByText("Save your token").waitFor();
      await button("Done").click();
      await page.getByText("Build bot").waitFor();
      await button("Create token").click();
      await page.getByLabel("Token name").fill("Support");
      await page.getByLabel("Permissions").selectOption("viewer");
      await page
        .getByRole("dialog")
        .getByLabel("Application", { exact: true })
        .selectOption({ label: "requests" });
      await page.getByRole("dialog").getByRole("button", { name: "Create token" }).click();
      await button("Done").click();
      await page.getByText("Read only", { exact: true }).waitFor();
      await screenshot(page, "tokens");
      await page.getByRole("link", { name: "Server settings" }).click();
      await page.getByRole("heading", { name: "Automatic resource allocation" }).waitFor();
      await page.getByText("Release idle workers").waitFor();
      assert.deepEqual(errors, []);
    } catch (e) {
      console.error(
        "Browser diagnostics",
        page.url(),
        errors,
        (await page.locator("body").innerText()).slice(0, 600),
      );
      await screenshot(page, "failure");
      throw e;
    }
  },
);

test(
  "dark mode, a small screen, keyboard navigation and a mixed app list",
  { timeout: 40000 },
  async (t) => {
    const kit = await fixture(t);
    const browser = await chromium.launch({
      executablePath,
      headless: true,
      chromiumSandbox: !process.env.CI,
      args: ["--no-proxy-server", "--host-resolver-rules=MAP *.apps.test 127.0.0.1, EXCLUDE localhost"],
    });
    t.after(() => browser.close());
    const ctx = await browser.newContext({
      viewport: { width: 360, height: 640 },
      colorScheme: "dark",
      reducedMotion: "reduce",
    });
    const cookie = await kit.login(consoleHost);
    await ctx.addCookies([
      { url: kit.url(consoleHost), name: cookie.split("=")[0], value: cookie.split("=")[1] },
    ]);
    const page = await ctx.newPage();
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await kit.starter("ideas", "guestbook", { mode: "public", allow: [] });
    await kit.starter("notes", "todo");
    await kit.starter("support", "board", { mode: "private", allow: ["@example.com"] });
    await page.goto(kit.url(consoleHost));
    await page.getByText("Team inbox", { exact: true }).waitFor();
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement.textContent), "Skip to content");
    const button = (name) => page.getByRole("button", { name, exact: true });
    await button("Open navigation").click();
    await page.waitForFunction(
      () => document.activeElement.getAttribute("aria-label") === "Close navigation",
    );
    await page.keyboard.press("Escape");
    await page.waitForFunction(
      () => document.activeElement.getAttribute("aria-label") === "Open navigation",
    );
    await screenFits(page);
    await button("New app").click();
    await page.getByLabel("Subdomain", { exact: true }).fill("team-tools");
    await page.getByRole("button", { name: /Guestbook/ }).click();
    await page.getByLabel("Who can use this app?").selectOption("public");
    await button("Deploy app").scrollIntoViewIfNeeded();
    const rect = await button("Deploy app").boundingBox();
    assert.ok(rect.y >= 0 && rect.y + rect.height <= 640);
    await screenshot(page, "dark-mobile-new");
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "detached" });
    await page.setViewportSize({ width: 1366, height: 876 });
    await screenFits(page);
    await page.mouse.move(1250, 811);
    await page.locator("#content").focus();
    await screenshot(page, "dark-catalog");
    await page.emulateMedia({ colorScheme: "light" });
    await screenshot(page, "overview");
    await page.getByText("Team inbox", { exact: true }).click();
    await page.getByText("Current deployment").waitFor();
    await page.emulateMedia({ colorScheme: "dark" });
    await screenshot(page, "dark-detail");
    assert.deepEqual(errors, []);
  },
);

test(
  "Daymark uses the UI library and Monitoring reports the live app",
  { timeout: 45000 },
  async (t) => {
    const kit = await fixture(t, { workerIdleSeconds: 120 });
    const browser = await chromium.launch({
      executablePath,
      headless: true,
      chromiumSandbox: !process.env.CI,
      args: ["--no-proxy-server", "--host-resolver-rules=MAP *.apps.test 127.0.0.1, EXCLUDE localhost"],
    });
    t.after(() => browser.close());
    const ctx = await browser.newContext({
      viewport: { width: 1350, height: 920 },
      reducedMotion: "reduce",
    });
    const host = "studio.apps.test";
    await kit.starter("studio", "dashboard");
    await kit.starter("feedback", "guestbook");
    await kit.starter("checklist", "todo");
    for (const domain of [consoleHost, host]) {
      const cookie = await kit.login(domain);
      await ctx.addCookies([
        { url: kit.url(domain), name: cookie.split("=")[0], value: cookie.split("=")[1] },
      ]);
    }
    const page = await ctx.newPage();
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const button = (name) => page.getByRole("button", { name, exact: true });
    try {
      await page.goto(kit.url(host));
      await button("New project").waitFor();
      await screenshot(page, "daymark-empty");
      for (const [title, stage] of [
        ["Client onboarding", "In progress"],
        ["Refresh brand kit", "Done"],
        ["Website research", "Planned"],
      ]) {
        await button("New project").click();
        await page.getByLabel("Project name").fill(title);
        await page.getByLabel("Stage", { exact: true }).selectOption(stage);
        await button("Create project").click();
        await page.getByText(title, { exact: true }).waitFor();
      }
      await screenFits(page);
      await screenshot(page, "daymark");
      await page.getByRole("searchbox").fill("research");
      assert.equal(await page.locator("tbody tr").count(), 1);
      await button("Open board").click();
      const card = page.locator("article").filter({ hasText: "Website research" });
      await card.getByLabel("Move card").selectOption("Done");
      await page.locator('[data-tone="mint"] article').filter({ hasText: "Website research" }).waitFor();
      await button("Calendar").click();
      await page.getByText("Website research", { exact: true }).waitFor();
      await button("Next month").click();
      await button("Files").click();
      await page.locator("input[type=file]").setInputFiles({
        name: "brief.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("Project brief"),
      });
      await page.getByText("brief.txt", { exact: true }).waitFor();
      await button("Delete brief.txt").click();
      await button("Delete permanently").click();
      await page.getByText("No files yet").waitFor();
      await page.setViewportSize({ width: 360, height: 780 });
      await button("Overview").click();
      await button("Switch theme").click();
      await screenFits(page);
      await page.getByLabel("Sort Projects").selectOption("0:1");
      assert.equal(
        await page.locator("tbody tr:first-child td:first-child div").textContent(),
        "Client onboarding",
      );
      assert.ok(await page.locator(".pk-scroll").evaluate((el) => el.scrollWidth <= el.clientWidth));
      await screenshot(page, "daymark-phone");
      await page.goto(kit.url(consoleHost) + "/monitor");
      await page.getByText("Daymark", { exact: true }).waitFor();
      await page.getByLabel("Time range").selectOption("30");
      await screenFits(page);
      await screenshot(page, "monitor-phone");
      await page.setViewportSize({ width: 1350, height: 920 });
      await screenshot(page, "monitor");
      await button("Pause").click();
      await button("Resume").waitFor();
      await page.getByLabel("Search apps").fill("studio");
      assert.equal(await page.locator(".mo-line .app-name").count(), 1);
      await page.locator(".mo-line .app-name").click();
      await page.getByText("Current deployment").waitFor();
      assert.deepEqual(errors, []);
    } catch (e) {
      console.error(errors, (await page.locator("body").innerText()).slice(0, 700));
      await screenshot(page, "ui-failure");
      throw e;
    }
  },
);
