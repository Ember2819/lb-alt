import test from "node:test";
import assert from "node:assert/strict";
import { fixture, consoleHost, owner } from "./fixture.mjs";
import { checkProvider, MagicAuth } from "../dist/host/mail.js";
import { settings } from "../dist/host/config.js";
import { random } from "../dist/runtime/crypto.js";
const workos = { apiKey: "sk_test_fixture", clientId: "client_fixture" };
const resend = { apiKey: "re_fixture", from: "hello@example.com" };
const authResponse = (email = owner) => ({
  user: { email, email_verified: true },
  access_token: "test-provider-token",
  authentication_method: "MagicAuth",
});
test("WorkOS sends and verifies a scoped OTP without SMTP, redirects or leaking provider tokens", async (t) => {
  const calls = [];
  const send = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, init, body });
    if (url.endsWith("/magic_auth"))
      return Response.json({
        object: "magic_auth",
        code: "015627",
        email: owner,
        radar_auth_attempt_id: "attempt_123",
      });
    return Response.json(authResponse());
  };
  const h = await fixture(t, { smtp: undefined, workos }, send);
  await h.starter("private");
  const host = "private.apps.test";
  const call = (host, endpoint, data) => h.call(host, "/_pk/" + endpoint, { data });
  await call(host, "code", { email: "forbidden@example.com" });
  assert.equal(calls.length, 0);
  const res = await call(host, "code", { email: owner });
  await Promise.all(h.gateway.auth.deliveries);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.workos.com/user_management/magic_auth");
  assert.equal(calls[0].init.headers.authorization, "Bearer " + workos.apiKey);
  assert.equal(calls[0].init.redirect, "error");
  assert.deepEqual(calls[0].body, { email: owner });
  assert.ok(!res.text.includes("015627"));
  const data = { email: owner, code: "015627" };
  assert.equal((await call(consoleHost, "verify", data)).status, 401);
  assert.equal((await call(host, "verify", { ...data, code: "000000" })).status, 401);
  assert.equal(calls.length, 1);
  const [a, b] = await Promise.all([call(host, "verify", data), call(host, "verify", data)]);
  assert.deepEqual([a.status, b.status].sort(), [200, 401]);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url, "https://api.workos.com/user_management/authenticate");
  assert.deepEqual(calls[1].body, {
    client_id: workos.clientId,
    client_secret: workos.apiKey,
    grant_type: "urn:workos:oauth:grant-type:magic-auth:code",
    code: data.code,
    email: owner,
    radar_auth_attempt_id: "attempt_123",
  });
  const signed = a.cookie ? a : b;
  assert.equal(signed.body.identity.email, owner);
  assert.ok(!signed.text.includes("provider-token"));
  assert.ok(!signed.text.includes(workos.apiKey));
  assert.equal((await h.call(host, "/_pk/session", { cookie: signed.cookie })).status, 200);
  assert.equal((await h.manage("me")).body.emailProvider, "WorkOS Magic Auth");
});
test("provider mismatch, unverified, withheld challenge, or provider denial cannot establish identity", async () => {
  for (const data of [
    authResponse("someone@example.org"),
    { ...authResponse(), user: { email: owner, email_verified: false } },
    { ...authResponse(), impersonator: { email: "support@example.org" } },
    { user: { email: owner, email_verified: true } },
    { pending_authentication_token: "placeholder" },
  ]) {
    const auth = new MagicAuth(workos, async () => Response.json(data));
    await assert.rejects(auth.authenticate(owner, "123456"), (e) => e.status === 401);
  }
  const expired = new MagicAuth(workos, async () => new Response(null, { status: 400 }));
  await assert.rejects(expired.authenticate(owner, "123456"), (e) => e.status === 401);
  const offline = new MagicAuth(workos, async () => {
    throw new Error("network");
  });
  await assert.rejects(offline.authenticate(owner, "123456"), (e) => e.status === 503);
});
test("Resend delivery uses a fixed HTTPS endpoint, generic send result and a host-bound local code", async (t) => {
  const calls = [];
  const h = await fixture(t, { smtp: undefined, resend }, async (url, init) => {
    calls.push({ url, init });
    return Response.json({ id: "message" });
  });
  const sent = await h.call(consoleHost, "/_pk/code", { data: { email: owner, cli: true } });
  await Promise.all(h.gateway.auth.deliveries);
  assert.equal(calls.length, 1);
  const { url, init } = calls[0];
  assert.equal(url, "https://api.resend.com/emails");
  assert.equal(init.redirect, "error");
  assert.equal(init.headers.authorization, "Bearer " + resend.apiKey);
  const msg = JSON.parse(init.body);
  assert.deepEqual(msg.to, [owner]);
  assert.equal(msg.from, "Pierkit <hello@example.com>");
  assert.match(msg.subject, /CLI for console.apps.test/);
  const code = msg.text.match(/\b\d{6}\b/)[0];
  assert.ok(!sent.text.includes(code));
  const verify = (cli) => h.call(consoleHost, "/_pk/verify", { data: { email: owner, code, cli } });
  assert.equal((await verify(false)).status, 401);
  assert.ok((await verify(true)).body.token);
});
test("provider selection and preflight support sending-only keys without test messages", async () => {
  const common = { domain: "apps.test", admins: [owner], key: random() };
  for (const value of [{}, { resend, workos }, { workos: { ...workos, clientId: "wrong" } }])
    assert.equal(settings.safeParse({ ...common, ...value }).success, false);
  const provider = settings.parse({ ...common, resend });
  const check = await checkProvider(provider, async (url, options) => {
    assert.equal(options.method, "GET");
    assert.match(url, /api\.resend\.com\/domains/);
    return Response.json({ name: "restricted_api_key" }, { status: 403 });
  });
  assert.match(check, /sending-only/);
  await assert.rejects(
    checkProvider(provider, async () => Response.json({ name: "invalid_api_key" }, { status: 401 })),
  );
  await assert.rejects(
    checkProvider(provider, async () =>
      Response.json({ data: [{ name: "example.com", status: "pending" }] }),
    ),
  );
  assert.match(
    await checkProvider(settings.parse({ ...common, workos }), async (_url, options) => {
      assert.equal(options.method, "GET");
      return Response.json({ data: [] });
    }),
    /WorkOS/,
  );
});
