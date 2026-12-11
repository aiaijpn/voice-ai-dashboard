"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const auth = require("../middleware/basicAuth");
const { groupRows, createHistoryService, keyFor, matches } = require("../services/operatorHistoryService");
const { createOperatorHistoryRouter } = require("../routes/operatorHistory");
const { frame } = require("../views/operator");
const bot = "test-bot";
const alice = "U" + "1".repeat(26) + "7f2a9c";
const bob = "U" + "a".repeat(32);
const stranger = "U" + "e".repeat(32);
const type = ["user_message","ai_reply","admin_message"];
const epoch = 1797022800000;
const row = (userId,time,text,source=type[0],botId=bot,memo="") =>
  [epoch+time,botId,userId,source===type[0]?text:"",source!==type[0]?text:"",memo,false,source];
const sourceRows = [
  row(alice,100,"昨日の交流会で名刺交換した佐藤です。"),
  row(bob,220,"見積の話"),
  row(alice,200,"<script>挨拶</script>",type[1]),
  row(alice,300,"栄一です",type[2]),
  row(alice,301,"栄一です",type[1],bot,"operator panel send (assistant mirror)"),
  row(stranger,900,"another bot",type[0],"other-bot"),
  row("not-line",1001,"not a user"),
  row(stranger,1002,"system event","system_event"),
];
test("相手ごとに時系列でまとめ、他Bot・内部イベント・送信ミラーを除外", () => {
  const result = groupRows(sourceRows,bot);
  assert.deepEqual(result.map((t) => t.userId),[alice,bob]);
  assert.equal(result[0].items.length,3);
  assert.equal(result[0].latest.text,"栄一です");
  assert.equal(result[0].id,keyFor({botId:bot,userId:alice}));
  assert.match(result[0].id,/^[a-f0-9]{64}$/);
  assert.ok(matches(result[0],undefined,"交流会"));
  assert.ok(matches(result[0],undefined,"７Ｆ２Ａ９Ｃ"));
  assert.ok(matches(result[0],"佐藤先生","佐藤先生"));
  assert.ok(!matches(result[0],undefined,"見積"));
});
test("無変更で既存Sheetsを読み、同時読取をまとめ、期限後は再読取", async () => {
  let count=0;
  let at=0;
  const h = createHistoryService({ getSpreadsheet:()=> "fake",getBotId:()=>bot,now:()=>at,getClient:()=>({
    spreadsheets:{values:{get:async (r)=>{
      assert.equal(r.spreadsheetId,"fake");
      assert.equal(r.range,"conversation_history!A2:H");
      count++;
      return {data:{values:sourceRows}};
    }}},
  }) });
  await Promise.all([h.list(),h.find(keyFor({botId:bot,userId:alice}))]);
  assert.equal(count,1);
  await h.list(); assert.equal(count,1);
  at=8001;
  await h.list(); assert.equal(count,2);
});
test("ログイン下で一覧・検索・詳細・宛先登録。保存時の相手はURLの履歴から決める", async () => {
  const app=express();
  app.use(express.urlencoded({extended:false}));
  process.env.BASIC_USER="test-operator";
  process.env.BASIC_PASS="fake";
  delete process.env.HANDOFF_PUBLIC_URL;
  delete process.env.RENDER_EXTERNAL_URL;
  const threads=groupRows(sourceRows,bot);
  const old=[{ botId:bot,userId:bob,alias:"高橋さん" }];
  let stored=[];
  let contactReadable=true;
  let historyReadable=true;
  app.use("/operator/conversations",auth,createOperatorHistoryRouter({
    conversations:{ list:async()=>{if(!historyReadable)throw Error("fake");return threads;},find:async(id)=>threads.find((r)=>r.id===id) },
    book:{list:async()=>{if(!contactReadable)throw Error("fake");return [...old,...stored];},save:async(r)=>stored.push(r)},
    handoffs:async()=>[{botId:bot,userId:bob}],
  }));
  const server=app.listen(0);
  const root="http://127.0.0.1:"+server.address().port;
  const authv="Basic "+Buffer.from("test-operator:fake").toString("base64");
  const path="/operator/conversations";
  const request=(suffix="",body,origin=root)=>fetch(root+path+suffix,{
    method:body?"POST":"GET",headers:{Authorization:authv,...(body?{Origin:origin}:{})},
    body:body?new URLSearchParams(body):undefined,redirect:"manual",
  });
  const id=threads[0].id;
  try {
    assert.equal((await fetch(root+path)).status,401);
    const listed=await request();
    assert.equal(listed.headers.get("cache-control"),"no-store");
    const listing=await listed.text();
    assert.match(listing,/名前未登録/); assert.match(listing,/相談登録なし/); assert.match(listing,/相談あり/);
    assert.ok(listing.indexOf("7f2a9c")<listing.lastIndexOf("高橋さん"));
    assert.ok(!listing.includes(alice));
    assert.match(listing,/href="\/operator">トップへ/);
    assert.match(listing,/summary aria-label="メニュー"/);
    const searched=await (await request("",{q:"交流会"})).text();
    assert.match(searched,/1人/); assert.doesNotMatch(searched,/高橋さん/);
    const details=await (await request("/"+id)).text();
    assert.match(details,/この人を宛先帳に登録/); assert.match(details,/&lt;script&gt;挨拶&lt;\/script&gt;/);
    assert.match(details,/交流会/); assert.doesNotMatch(details,/引き継ぎを解除/);
    assert.equal((await request("/"+id+"/contact",{alias:"誤送信"},"https://invalid.example")).status,403);
    assert.equal((await request("/"+id+"/contact",{alias:" "})).status,400);
    const saving=await request("/"+id+"/contact",{alias:" 佐藤さん ",botId:"other",userId:bob});
    assert.equal(saving.status,303);
    assert.deepEqual(stored,[{botId:bot,userId:alice,alias:"佐藤さん"}]);
    assert.match(await (await request("/"+id+"?saved=1")).text(),/宛先帳に保存しました/);
    assert.match(await (await request()).text(),/佐藤さん/);
    assert.equal((await request("/"+alice)).status,404);
    const filler = Array.from({length:42}, (_,i)=>({sourceType:"ai_reply",timestamp:epoch+i+400,text:"追加 "+i}));
    threads[0].items.push(...filler);
    const older=await (await request("/"+id+"?page=2")).text();
    assert.match(older,/45件中 1〜5件/);
    assert.match(older,/昨日の交流会/);
    assert.doesNotMatch(older,/追加 41/);
    contactReadable=false;
    assert.match(await (await request()).text(),/宛先帳を読み込めなかった/);
    historyReadable=false;
    assert.equal((await request()).status,503);
  } finally { await new Promise((done)=>server.close(done)); }
});
test("共通ヘッダーにトップとメニューがあり、送信操作を置かない", () => {
  for(const key of ["home","history","message","settings","handoffs"]){
    const html=frame("確認","<p>本文</p>",key);
    assert.match(html,/href="\/operator">トップへ/);
    assert.match(html,/nav aria-label="全画面メニュー"/);
    assert.match(html,/href="\/operator\/conversations"/);
    assert.doesNotMatch(html,/action="\/operator\/confirm"/);
  }
});
