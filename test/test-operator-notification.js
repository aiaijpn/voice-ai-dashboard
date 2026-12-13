"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { createDailyNotifier, digest, localCutoff, periodStart } = require("../notifications/dailyPolicy");
const { purpose, consumeCommand } = require("../notifications/operatorTest");
const { createNotificationApi, createNotificationUi } = require("../routes/operatorNotification");
const { createNotificationStore } = require("../repositories/operatorNotificationRepository");
const { randomUUID } = require("node:crypto");
const owner = "U" + "1".repeat(32);
const stranger = "U" + "2".repeat(32);
const token = "a".repeat(64);
const other = "b".repeat(64);
const msg = "コウメイ君からのテスト通知です";
const time = (v) => Date.parse("2026-12-" + v + ":00+09:00");
const event = (at, key=token, id=owner, src="user") => ({
  type:"message",timestamp:at,source:{type:src,userId:id},message:{type:"text",text:"通知許可 "+digest(key)},
});
function memorySheets() {
  const tabs = new Map();
  const sheets = {
    get: async()=>({data:{sheets:[...tabs.keys()].map(title=>({properties:{title}}))}}),
    batchUpdate: async({requestBody})=>{
      const tab=requestBody.requests[0].addSheet.properties.title;
      assert.ok(!tabs.has(tab)); tabs.set(tab,[]);
    },
    values:{
      get:async({range})=>({data:{values:[tabs.get(range.split("!")[0])||[]]}}),
      update:async({range,requestBody,valueInputOption})=>{
        assert.equal(valueInputOption,"RAW");
        const tab=range.split("!")[0];
        assert.ok(tabs.has(tab));
        tabs.set(tab,requestBody.values[0]);
      },
    },
  };
  return {tabs,factory:(env="production")=>createNotificationStore({getSpreadsheet:()=>"fake",
    getClient:()=>({spreadsheets:sheets}),getEnv:()=>env})};
}
test("日本時間の翌日02時、日付またぎ、前日枠との境界",()=>{
  assert.equal(localCutoff(time("12T01:57"),"02:00",1),time("13T02:00"));
  assert.equal(localCutoff(time("12T23:58"),"02:00",1),time("13T02:00"));
  assert.equal(periodStart(time("12T01:59"),"02:00"),time("11T02:00"));
  assert.equal(periodStart(time("12T02:00"),"02:00"),time("12T02:00"));
  assert.equal(localCutoff(time("31T23:58"),"02:00",1),Date.parse("2027-01-01T02:00:00+09:00"));
});
test("同じ許可で連続送信、全許可で20回、再起動と02時境界でも上限が維持される",async()=>{
  let at=time("12T01:55");
  const pushed=[];
  const {tabs,factory}=memorySheets();
  const create=(env)=>createDailyNotifier({store:factory(env),recipient:()=>owner,messages:{[purpose]:msg},now:()=>at,
    deliver:async(value)=>{pushed.push(value);return true;}});
  let svc=create();
  assert.equal((await svc.policy()).dailyLimit,20);
  assert.equal(tabs.size,0); // a dashboard read does not create any tab
  assert.equal((await svc.send(token,purpose)).state,"awaiting_approval");
  for (const [evt,verified] of [[event(at),false],[event(at,token,stranger),true],[event(at,token,owner,"group"),true],[event(at-301000),true]]) {
    assert.equal(await consumeCommand(evt,verified,svc.authorize),true);
  }
  assert.equal((await svc.status(token,purpose)).state,"awaiting_approval");
  await consumeCommand(event(at),true,svc.authorize);
  await consumeCommand(event(at,other),true,svc.authorize);
  assert.equal((await svc.status(token,purpose)).expiresAt,time("13T02:00"));
  assert.equal((await svc.status(digest(token),purpose)).state,"awaiting_approval");
  assert.equal((await create("staging").status(token,purpose)).state,"awaiting_approval");
  const first=randomUUID();
  const outcomes=await Promise.all([svc.send(token,purpose,first),svc.send(token,purpose,first)]);
  assert.ok(outcomes.some(x=>x.state==="accepted"));
  assert.equal(pushed.length,1);
  assert.equal((await svc.send(token,purpose,randomUUID())).state,"accepted");
  assert.equal(pushed.length,2);
  assert.notEqual(pushed[0].retryKey,pushed[1].retryKey);
  const many = await Promise.all(Array.from({length:19},(_,i)=>svc.send(i%2?token:other,purpose,randomUUID())));
  assert.equal(many.filter(x=>x.state==="accepted").length,18);
  assert.equal(many.filter(x=>x.state==="daily_limit").length,1);
  svc=create();
  assert.equal((await svc.status(other,purpose)).state,"daily_limit");
  assert.equal((await svc.send(token,purpose,first)).state,"accepted");
  assert.equal(pushed.length,20);
  assert.ok(pushed.every(p=>p.recipient===owner && p.text===msg));
  at=time("12T02:00");
  assert.equal((await svc.status(token,purpose)).remaining,20);
  assert.equal((await svc.send(token,purpose,randomUUID())).state,"accepted");
  at=time("13T02:00");
  assert.equal((await svc.status(token,purpose)).state,"expired");
  assert.equal((await svc.send(other,purpose,randomUUID())).state,"expired");
  assert.equal(pushed.length,21);
});
test("ダッシュボードで設定保存、既存許可と新規許可、失敗と再送、固定送信に対する制約",async()=>{
  let at=time("12T08:00");
  let attempts=0;
  const {factory}=memorySheets();
  const service=createDailyNotifier({store:factory(),recipient:()=>owner,messages:{[purpose]:msg},now:()=>at,
    deliver:async()=>{attempts++;return false;}});
  const app=express();
  app.use(express.json(),express.urlencoded({extended:false}));
  app.use("/api/notifications",createNotificationApi(service));
  app.use("/operator/notifications",createNotificationUi(service));
  const server=app.listen(0);
  const base="http://127.0.0.1:"+server.address().port;
  const api=async(method="GET",selected=token,body,id)=>{
    const r=await fetch(base+"/api/notifications/self-test",{method,
      headers:{Authorization:"Bearer "+selected,...(id?{"Idempotency-Key":id}:{}),...(body?{"Content-Type":"application/json"}:{})},
      body:body?JSON.stringify(body):undefined});
    assert.equal(r.headers.get("cache-control"),"no-store");
    return [r.status,(await r.json()).state];
  };
  const setting=(cutoff,dailyLimit,origin=base)=>fetch(base+"/operator/notifications/settings",{method:"POST",
    headers:{Origin:origin},body:new URLSearchParams({cutoff,dailyLimit}),redirect:"manual"});
  try {
    const page=await (await fetch(base+"/operator/notifications")).text();
    assert.match(page,/name="cutoff" value="02:00"/);
    assert.match(page,/name="dailyLimit" value="20"/);
    assert.deepEqual(await api("GET","wrong"),[401,"invalid"]);
    assert.deepEqual(await api(),[403,"awaiting_approval"]);
    await consumeCommand(event(at),true,service.authorize);
    const before=await service.status(token,purpose);
    assert.equal((await setting("04:30","2","https://unrelated.example")).status,403);
    assert.equal((await setting("25:00","2")).status,400);
    assert.equal((await setting("04:30","-1")).status,400);
    assert.equal((await setting("04:30","2")).status,303);
    await consumeCommand(event(at,other),true,service.authorize);
    assert.equal((await service.status(token,purpose)).expiresAt,before.expiresAt);
    assert.equal((await service.status(other,purpose)).expiresAt,time("13T04:30"));
    assert.deepEqual(await api("POST",token,{recipient:stranger,text:"任意"}),[400,"unexpected_body"]);
    assert.deepEqual(await api("POST",token,undefined,"bad"),[400,"invalid_request"]);
    const id=randomUUID();
    assert.deepEqual(await api("POST",token,undefined,id),[502,"not_confirmed"]);
    assert.deepEqual(await api("POST",token,undefined,id),[502,"not_confirmed"]);
    assert.deepEqual(await api("POST",other,undefined,randomUUID()),[502,"not_confirmed"]);
    assert.deepEqual(await api("POST",token,undefined,randomUUID()),[429,"daily_limit"]);
    assert.equal(attempts,2);
    const reloaded=createDailyNotifier({store:factory(),recipient:()=>owner,messages:{[purpose]:msg},now:()=>at,deliver:()=>true});
    assert.deepEqual(await reloaded.policy(),{cutoff:"04:30",dailyLimit:2,used:2,resetAt:time("13T04:30")});
    assert.equal((await setting("04:30","0")).status,303);
    assert.match(await (await fetch(base+"/operator/notifications")).text(),/独自の日次上限なし/);
    assert.equal((await service.status(token,purpose)).remaining,null);
  } finally { await new Promise(resolve=>server.close(resolve)); }
});

test("本人宛の従来の日次枠は解除され、許可期限と再送の重複防止は維持される",async()=>{
  let at=time("12T08:00");
  const {factory}=memorySheets();
  const store=factory();
  const pushed=[];
  const service=createDailyNotifier({store,recipient:()=>owner,messages:{[purpose]:msg},now:()=>at,defaultToUnlimited:true,
    deliver:async d=>{pushed.push(d);return true;}});
  assert.equal((await service.policy()).dailyLimit,0);
  assert.equal((await service.send(token,purpose,randomUUID())).state,"awaiting_approval");
  assert.equal(await service.authorize({proof:digest(token),actor:stranger,issuedAt:at,purpose}),false);
  assert.equal(await service.authorize({proof:digest(token),actor:owner,issuedAt:at,purpose}),true);
  assert.equal((await service.status(token,purpose)).remaining,null);
  const key=randomUUID();
  await Promise.all([service.send(token,purpose,key),service.send(token,purpose,key)]);
  for(let i=0;i<22;i++)assert.equal((await service.send(token,purpose,randomUUID())).state,"accepted");
  assert.equal(pushed.length,23);
  assert.ok(pushed.every(p=>p.recipient===owner));
  await service.changePolicy({cutoff:"02:00",dailyLimit:1});
  assert.equal((await service.status(token,purpose)).state,"daily_limit");
  await service.changePolicy({cutoff:"02:00",dailyLimit:0});
  assert.equal((await service.status(token,purpose)).remaining,null);
  at=time("13T02:00");
  assert.equal((await service.send(token,purpose,randomUUID())).state,"expired");
});
