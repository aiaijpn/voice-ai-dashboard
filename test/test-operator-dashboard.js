"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const express = require("express");
const basicAuth = require("../middleware/basicAuth");
const { createOperatorRouter } = require("../routes/operatorPanel");
const { createContacts, keyOf } = require("../repositories/operatorContacts");
const alice = { botId: "test-bot", userId: "U" + "a".repeat(32), alias: "相談者A <確認>" };
const bob = { botId: "test-bot", userId: "U" + "b".repeat(32), alias: "相談者B" };
const id = "12345678-1234-1234-1234-123456789abc";

test("管理画面、宛先帳、確認・重複防止、個別結果、全員配信の分離", async () => {
  const app = express();
  const rows = [alice,bob];
  const pushes = [];
  const broadcasts = [];
  let now = 0;
  let readable = true;
  process.env.BASIC_USER = "test-operator";
  process.env.BASIC_PASS = "test-only";
  delete process.env.HANDOFF_PUBLIC_URL;
  delete process.env.RENDER_EXTERNAL_URL;
  app.use(express.urlencoded({extended:false}));
  app.use("/operator", basicAuth, createOperatorRouter({
    book: { list: async () => { if (!readable) throw Error("mock"); return rows; },
      save: async (r) => { rows.splice(rows.findIndex((x) => keyOf(x) === keyOf(r)),1,r); } },
    handoffs: {list: async () => [{...alice,id}]}, readHandoffConfig: () => ({}),
    readProfile: () => ({profile_text:"fixture"}),
    send: async (arg) => { pushes.push(arg); return arg.userId === alice.userId ? {success:true} : {success:false,data:{delivered:true}}; },
    broadcast: async (arg) => { broadcasts.push(arg); return {success:true}; }, now: () => now,
  }));
  const server = app.listen(0);
  const root = "http://127.0.0.1:" + server.address().port;
  const auth = "Basic " + Buffer.from("test-operator:test-only").toString("base64");
  const get = (path) => fetch(root + "/operator" + path, {headers:{Authorization:auth}});
  const post = (path, entries, origin = root) => fetch(root + "/operator" + path, {
    method:"POST", headers:{Authorization:auth,Origin:origin}, body:new URLSearchParams(entries), redirect:"manual",
  });
  const token = async (r) => {
    assert.equal(r.status,200);
    const content = await r.text();
    const match = content.match(/name="id" value="([0-9a-f-]+)"/);
    assert.ok(match);
    return [match[1],content];
  };
  try {
    assert.equal((await fetch(root+"/operator/messages")).status,401);
    assert.equal((await post("/contacts",alice,"https://invalid.example")).status,403);
    assert.match(await (await get("")).text(), /href="\/operator\/handoffs">業務自動化相談の対応一覧/);
    assert.match(await (await get("/settings")).text(), /fixture/);
    const messages = await (await get("/messages?handoff="+id)).text();
    assert.match(messages,/相談者A &lt;確認&gt;/);
    assert.match(messages,/name="recipient"[^>]+ checked/);
    assert.match(messages,/全員配信/);
    assert.equal((await post("/contacts",{...bob,alias:"名前を変更"})).status,303);
    assert.match(await (await get("/messages")).text(),/名前を変更/);
    assert.equal((await post("/selected",{recipient:"unknown",message:"mock"})).status,400);
    const [first, preview] = await token(await post("/selected",[
      ["recipient",keyOf(alice)],["recipient",keyOf(alice)],["recipient",keyOf(bob)],["message","<原稿>"],
    ]));
    assert.match(preview,/送信先 2名/);
    assert.match(preview,/&lt;原稿&gt;/);
    assert.equal(pushes.length,0);
    assert.equal((await post("/confirm",{id:first},"https://invalid.example")).status,403);
    const results = await Promise.all([post("/confirm",{id:first}),post("/confirm",{id:first})]);
    assert.deepEqual(results.map((r) => r.status).sort(),[200,409]);
    assert.match(await results.find((r) => r.status===200).text(),/履歴保存に失敗（再送不要）/);
    assert.deepEqual(pushes.map((p) => p.userId),[alice.userId,bob.userId]);
    assert.equal(broadcasts.length,0);
    const [all] = await token(await post("/broadcast",{message:"mock"}));
    assert.equal(broadcasts.length,0);
    assert.equal((await post("/confirm",{id:all})).status,200);
    assert.equal(broadcasts.length,1);
    readable = false;
    assert.match(await (await get("/messages")).text(),/宛先帳を読み込めません/);
    const [direct] = await token(await post("/send",{...alice,message:"mock"}));
    now = 600001;
    assert.equal((await post("/confirm",{id:direct})).status,409);
    assert.equal(pushes.length,2);
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test("宛先帳は読み取りだけでは作らず、RAWで保存し、再起動後に読んで同じIDを改名", async () => {
  let exists = false;
  const data = [];
  let writes = 0;
  const sheets = {
    get: async () => ({data:{sheets: exists ? [{properties:{title:"operator_contacts"}}] : []}}),
    batchUpdate: async () => { exists = true; writes++; },
    values:{
      get: async () => ({data:{values:data}}),
      update: async ({range,valueInputOption,requestBody}) => {
        assert.equal(valueInputOption,"RAW"); writes++;
        data[Number(range.match(/A(\d+)/)[1])-1] = requestBody.values[0];
      },
      append: async ({valueInputOption,requestBody}) => { assert.equal(valueInputOption,"RAW"); writes++; data.push(requestBody.values[0]); },
    },
  };
  const options = { getClient: () => ({spreadsheets:sheets}),getSpreadsheet: () => "fixture" };
  const first = createContacts(options);
  assert.deepEqual(await first.list(),[]);
  assert.equal(writes,0);
  await Promise.all([first.save({...alice,alias:"=名前"}),first.save(bob)]);
  const second = createContacts(options);
  assert.equal((await second.list())[0].alias,"=名前");
  await second.save({...alice,alias:"改名"});
  const all = await second.list();
  assert.equal(all.length,2);
  assert.equal(all[0].alias,"改名");
});
