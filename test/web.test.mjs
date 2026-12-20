import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { random } from "../dist/runtime/crypto.js";
import { compile } from "../dist/cli/compiler.js";
import { scaffold } from "../dist/cli/scaffold.js";
import { fixture, owner } from "./fixture.mjs";

const endpointApp = `import {backend,table,string,json,text,empty,AppError} from "pierkit/server";
const api=backend({log:table({event:string()})});
export default api.app({
  name:"Web service",
  endpoints:{
    bytes:api.endpoint({method:"POST",path:"/api/ingest/:topic"},async({db,env},req)=>{
      if(!env.HOOK_KEY || req.headers.get("authorization")!=="Bearer "+env.HOOK_KEY)throw new AppError("Missing key.",401);
      const value=await req.text();
      await db.log.insert({event:req.params.topic + ":" + value});
      if(req.query.has("fail"))return empty({status:409});
      return json({path:req.path,body:value,cookie:req.headers.get("cookie")},{status:201,headers:{
        "set-cookie":"injected=1","cache-control":"public","X-Result":"created",
      }});
    }),
    fallback:api.endpoint({method:"GET",path:"/api/*"},(_ctx,req)=>json({tail:req.params["*"]})),
    count:api.endpoint({method:"GET",path:"/api/count"},async({db})=>text(String(await db.log.where().count()))),
    item:api.endpoint({method:"GET",path:"/api/:name"},(_ctx,req)=>text(req.params.name)),
    failure:api.endpoint({method:"GET",path:"/failure"},({env})=>{throw new Error("Do not expose "+env.HOOK_KEY);}),
  },
  actions:{ping:api.action({echo:string()},(_,args)=>args.echo,{tool:"Echo an input."})}
});`;
const publicMode = { mode: "public", allow: [] };
test("HTTP endpoints honor access, filter headers, roll back non-success writes and match routes", async (t) => {
  const h = await fixture(t);
  const dir = mkdtempSync(join(tmpdir(), "pierkit-web-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  scaffold(dir, "blank", false, "hooks");
  writeFileSync(join(dir, "server/index.ts"), endpointApp);
  const artifact = await compile(dir);
  const secret = random();
  const deployed = await h.manage("deploy", {
    data: { name: "hooks", artifact, env: { HOOK_KEY: secret } },
  });
  assert.equal(deployed.status, 201);
  const call = (path, params) => h.call("hooks.apps.test", path, params);
  assert.equal((await call("/api/count")).status, 401);
  assert.equal((await call("/api/ingest/data", { data: {} })).status, 401);
  assert.equal((await h.manage("apps/hooks/access", { data: { policy: publicMode } })).status, 200);
  const { cookie, body } = await call("/_pk/session");
  assert.equal(body.tools.length, 1);
  assert.equal(body.tools[0].name, "ping");
  assert.deepEqual(body.tools[0].inputSchema.required, ["echo"]);
  assert.equal(
    (await call("/_pk/actions/ping", { cookie, data: { echo: "hello" } })).body.value,
    "hello",
  );
  assert.equal((await call("/_pk/actions/ping", { cookie, data: { echo: true } })).status, 400);
  const payload = { cookie, raw: "contents", method: "POST", token: secret, type: "text/plain" };
  const path = "/api/ingest/news%20item";
  assert.equal((await call(path, { ...payload, token: "wrong" })).status, 401);
  assert.equal(
    (await call(path, { ...payload, headers: { origin: "https://elsewhere.example" } })).status,
    403,
  );
  const sent = await call(path, payload);
  assert.equal(sent.status, 201, sent.text);
  assert.deepEqual(sent.body, { path, body: "contents", cookie: null });
  assert.equal(sent.headers["x-result"], "created");
  assert.equal(sent.headers["set-cookie"], undefined);
  assert.equal(sent.headers["cache-control"], "private, no-store");
  assert.equal((await call(path + "?fail", payload)).status, 409);
  assert.equal((await call("/api/count")).text, "1");
  assert.equal((await call("/api/count", { method: "HEAD" })).text, "");
  assert.equal((await call("/api/item%20one")).text, "item one");
  assert.equal((await call("/api/some/more")).body.tail, "some/more");
  const err = await call("/failure");
  assert.equal(err.status, 500);
  assert.ok(!err.text.includes(secret));
  const log = (await h.manage("apps/hooks/logs")).text;
  assert.ok(log.includes("[redacted]") && !log.includes(secret));
});

test("policy updates cannot silently open an account-only app, even by direct deploy", async (t) => {
  const h = await fixture(t);
  const app = await h.starter("inbox", "board");
  const artifact = JSON.parse(
    readFileSync(new URL("../dist/host/starters/board.json", import.meta.url)),
  ).artifact;
  assert.equal(
    (await h.manage("deploy", { data: { id: app.id, name: app.slug, artifact, policy: publicMode } }))
      .status,
    400,
  );
  assert.equal((await h.manage("apps/inbox/access", { data: { policy: publicMode } })).status, 400);
  const cookie = await h.login("inbox.apps.test");
  const session = () => h.call("inbox.apps.test", "/_pk/session", { cookie });
  assert.equal((await session()).status, 200);
  assert.equal(
    (await h.manage("apps/inbox/users", { data: { action: "deny", email: owner } })).status,
    200,
  );
  assert.equal((await session()).status, 401);
  assert.deepEqual((await h.manage("apps/inbox/access")).body, { mode: "private", allow: [] });
  const next = await h.manage("deploy", { data: { name: app.slug, id: app.id, artifact } });
  assert.equal(next.status, 201);
  assert.deepEqual(next.body.policy.allow, []);
  await h.manage("apps/inbox/users", { data: { action: "approve", email: owner } });
  assert.equal((await session()).status, 401);
  assert.deepEqual((await h.manage("apps/inbox/access")).body.allow, [owner]);
});
