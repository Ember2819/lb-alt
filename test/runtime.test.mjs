import { test } from "node:test";
import assert from "node:assert/strict";
import { AppDatabase } from "../dist/runtime/database.js";
import { prepare, Engine, Queue } from "../dist/runtime/engine.js";
import { checkManifest } from "../dist/runtime/validation.js";
import { isPublic } from "../dist/runtime/outbound.js";
import { build } from "esbuild";

const source = `
import {backend,table,string,userId,number,choice,boolean,AppError,json} from "./dist/sdk/server.js";
const api = backend({notes:table({
  text:string().min(1),owner:userId(),value:number().int().optional(),
  tag:choice("a","b").default("a"),flag:boolean().default(false)
}).index("by_value",["value"]).index("by_owner",["owner","createdAt"])});
export default api.app({
  name:"Unit tests",
  queries:{
    list:api.query({},ctx=>ctx.db.notes.where().collect()),
    invalid:api.query({},ctx=>ctx.db.notes.insert({text:"x",owner:ctx.auth.userId})),
    probe:api.query({},async ctx=>{
      const check = fn=>Promise.resolve().then(fn).then(()=>true,()=>false);
      ctx.log.info(ctx.env.SECRET);
      return Promise.all([check(()=>Deno.env.get("HOME")),check(()=>Deno.readTextFile("/etc/hostname")),check(()=>Deno.connect({hostname:"127.0.0.1",port:1})),check(()=>fetch("http://localhost"))]);
    }),
  },
  mutations:{
    add:api.mutation({text:string().min(1),fail:boolean().default(false)},async(ctx,args)=>{
      const row=await ctx.db.notes.insert({text:args.text,owner:ctx.auth.requireIdentity().userId});
      if(args.fail) throw new AppError("No thank you",409);
      return row;
    }),
    loop:api.mutation({},async ctx=>{
      await ctx.db.notes.insert({text:"lost",owner:ctx.auth.userId});
      while(true){}
    }),
  },
  endpoints:{
    fail:api.endpoint({method:"POST",path:"/fail"},async(ctx,req)=>{
      await ctx.db.notes.insert({text:await req.text(),owner:ctx.auth.userId});
      return json({ok:false},{status:422});
    }),
  },
});
`;
const guest = { userId: "gst_example123", isGuest: true, isSignedIn: false, email: null };
async function fixture(t) {
  const code = (
    await build({
      stdin: { contents: source, resolveDir: process.cwd() },
      bundle: true,
      globalName: "__pierkit",
      format: "iife",
      write: false,
    })
  ).outputFiles[0].text;
  const logs = [];
  const log = (level, message) => logs.push({ level, message });
  const { worker, manifest } = await prepare(code, log);
  const db = new AppDatabase(":memory:");
  const engine = new Engine(db, code, manifest, log, false);
  worker.close();
  t.after(() => engine.close());
  db.migrate(manifest.schema);
  const invoke = (group, name, args = {}, other = {}, timeout) =>
    engine.invoke({ group, name, args, identity: guest, env: { SECRET: "hide-me" }, ...other }, timeout);
  return { engine, db, invoke, logs, manifest };
}
test("runtime commits successful calls, rolls back errors and kills wedged handlers", async (t) => {
  const { invoke, db } = await fixture(t);
  await assert.rejects(invoke("mutations", "add", { text: "" }), /length/);
  await assert.rejects(invoke("mutations", "add", { text: "good", unknown: 1 }), /Unknown field/);
  assert.equal((await invoke("mutations", "add", { text: "good" })).changed, true);
  await assert.rejects(invoke("mutations", "add", { text: "bad", fail: true }), (e) => e.status === 409);
  await assert.rejects(invoke("queries", "invalid"), /handler failed/);
  const result = await invoke(
    "endpoints",
    "fail",
    {},
    {
      request: {
        url: "https://example.test/fail",
        method: "POST",
        params: {},
        headers: [],
        body: "YmFk",
      },
    },
  );
  assert.equal(result.value.status, 422);
  assert.equal(result.changed, false);
  await assert.rejects(invoke("mutations", "loop", {}, {}, 120), (e) => e.status === 504);
  const { value } = await invoke("queries", "list");
  assert.equal(value.length, 1);
  assert.equal(value[0].text, "good");
  assert.equal(value[0].tag, "a");
  assert.equal(db.stats().rows, 1);
});
test("sandbox has no ambient permissions, redacts secrets and enforces read-only calls", async (t) => {
  const { invoke, logs } = await fixture(t);
  assert.deepEqual((await invoke("queries", "probe")).value, [false, false, false, false]);
  assert.ok(logs.some((l) => l.message === "[redacted]"));
  assert.ok(!JSON.stringify(logs).includes("hide-me"));
});
test("keyset pagination includes nulls, ties and stable continuations in both orders", async (t) => {
  const { db } = await fixture(t);
  const run = (op, p) => db.run(op, { ...p, table: "notes" }, true);
  for (const [i, value] of [undefined, 3, -2, undefined, 1, 3, 0].entries()) {
    const data = { text: String(i), owner: guest.userId };
    if (value !== undefined) data.value = value;
    run("insert", { data });
  }
  for (const order of ["asc", "desc"]) {
    const selection = { index: "by_value", order, filters: [] };
    const items = [];
    let cursor;
    do {
      const page = run("paginate", { selection, options: { limit: 2, cursor } });
      cursor = page.cursor;
      assert.equal(page.done, !cursor);
      items.push(...page.items.map((x) => x.text));
      if (cursor)
        assert.throws(
          () =>
            run("paginate", {
              selection: { ...selection, index: "by_creation" },
              options: { limit: 1, cursor },
            }),
          /invalid/,
        );
    } while (cursor);
    const expected = ["0", "3", "2", "6", "4", "1", "5"];
    assert.deepEqual(items, order === "asc" ? expected : expected.reverse());
  }
  const selection = { index: "by_value", order: "asc", filters: [["value", "gte", 0]] };
  assert.equal(run("count", { selection }), 4);
  const one = run("first", { selection });
  assert.equal(one.value, 0);
  assert.equal(run("update", { id: one.id, data: { value: null } }).value, undefined);
  assert.throws(() => run("delete", { id: 42 }), /row ID/);
});
test("schema validation preserves data and requires up-to-date drop counts", async (t) => {
  const { db, invoke, manifest } = await fixture(t);
  await invoke("mutations", "add", { text: "old" });
  const next = structuredClone(manifest.schema);
  next.notes.fields.extra = { kind: "boolean" };
  assert.throws(() => db.migrate(next), /Incompatible/);
  assert.equal(db.rows("notes", 0, 10)[0].extra, undefined);
  next.notes.fields.extra.fallback = false;
  db.migrate(next);
  assert.equal(db.rows("notes", 0, 10)[0].extra, false);
  assert.throws(() => db.migrate({}), /delete 1 rows/);
  assert.throws(() => db.migrate({}, { notes: 0 }), /delete 1 rows/);
  assert.equal(db.stats().rows, 1);
  db.migrate({}, { notes: 1 });
  assert.equal(db.stats().rows, 0);
  const invalid = structuredClone(manifest);
  invalid.schema["name'"] = next.notes;
  assert.throws(() => checkManifest(invalid));
});
test("guest upgrade transfers only declared references and owned blobs", async (t) => {
  const { db, invoke } = await fixture(t);
  const account = { userId: "usr_example123", email: "a@example.com", isGuest: false, isSignedIn: true };
  const { key } = db.putFile("file.txt", Buffer.from("test"), "text/plain", false, guest.userId);
  assert.equal(db.file(key, account), null);
  await invoke("mutations", "add", { text: guest.userId });
  await invoke("upgrade", "", {}, { guestId: guest.userId, identity: account });
  const record = db.rows("notes", 0, 1)[0];
  assert.equal(record.text, guest.userId);
  assert.equal(record.owner, account.userId);
  assert.equal(db.file(key, guest), null);
  assert.equal(db.file(key, account).bytes.toString(), "test");
});
test("queues serialize jobs and survive rejection", async () => {
  const queue = new Queue();
  const order = [];
  await Promise.allSettled([
    queue.run(async () => {
      await new Promise((r) => setTimeout(r, 5));
      order.push(1);
      throw new Error();
    }),
    queue.run(() => order.push(2)),
  ]);
  assert.deepEqual(order, [1, 2]);
  assert.equal(queue.size, 0);
});
test("outbound network policy denies private and special IP ranges", () => {
  for (const address of [
    "127.0.0.1",
    "10.0.0.1",
    "192.168.1.1",
    "172.18.0.3",
    "100.64.0.1",
    "169.254.169.254",
    "168.63.129.16",
    "0.0.0.0",
    "::1",
    "::ffff:127.0.0.1",
    "fe80::1",
    "fc00::1",
    "2001:db8::1",
  ])
    assert.equal(isPublic(address), false, address);
  for (const address of ["8.8.8.8", "2606:4700:4700::1111"])
    assert.equal(isPublic(address), true, address);
});
