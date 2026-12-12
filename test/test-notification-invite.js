"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const {once} = require("node:events");
const express = require("express");
const {empty,valid,createPilot,commandHandler} = require("../notifications/invitePilot");
const {createInviteUi} = require("../routes/notificationInvite");
const {createNotificationStore} = require("../repositories/operatorNotificationRepository");
const basicAuth = require("../middleware/basicAuth");
const {frame} = require("../views/operator");
const a="U"+"a".repeat(32), b="U"+"b".repeat(32), key="c".repeat(32);
function memory() {
  const state=empty();
  return {state, inspect:async fn=>fn(state),transact:async fn=>fn(state).value};
}
function fixture() {
  let now=100;
  const store=memory(),pilot=createPilot({store,now:()=>now,generate:()=>key});
  return {pilot,store,advance:(ms)=>{now+=ms;}};
}
test("single outstanding invite, 24-hour expiration, no raw key stored",async()=>{
  const {pilot,store,advance}=fixture();
  assert.equal((await pilot.status()).state,"empty");
  assert.deepEqual(await pilot.issue(),{state:"issued",key,until:86400100});
  assert.equal(valid(store.state),true);
  assert.ok(!JSON.stringify(store.state).includes(key));
  assert.equal((await pilot.issue()).state,"pending");
  advance(86400000);
  assert.equal(await pilot.claim(a,key),false);
  assert.equal((await pilot.issue()).state,"issued");
});
test("redemption binds exactly one user and revocation resets the slot",async()=>{
  const {pilot,store}=fixture();
  await pilot.issue();
  assert.equal(await pilot.claim(a,"f".repeat(32)),false);
  assert.deepEqual(await Promise.all([pilot.claim(a,key),pilot.claim(b,key)]),[true,false]);
  assert.equal(await pilot.eligible(a),true);
  assert.equal(await pilot.eligible(b),false);
  assert.equal((await pilot.issue()).state,"enrolled");
  assert.ok(!JSON.stringify(store.state).includes(a));
  await pilot.clear();
  assert.equal(await pilot.eligible(a),false);
  assert.equal(await pilot.claim(a,key),false);
});
test("only signed direct LINE commands get handled; plain chat remains unchanged",async()=>{
  const {pilot}=fixture(), replies=[];
  const handle=commandHandler({pilot,reply:async(token,m)=>replies.push(m[0].text)});
  const event=text=>({replyToken:"test",type:"message",message:{type:"text",text},source:{type:"user",userId:a}});
  const claim=event("/通知招待 "+key);
  await pilot.issue();
  for(const ev of [{...claim,source:{type:"group",userId:a}},{...claim,mode:"standby"}]){
    assert.equal(await handle(ev,true),true);
  }
  assert.equal(await handle(claim,false),true);
  assert.equal(await pilot.eligible(a),false);
  assert.equal(replies.length,0);
  for(const text of ["通知連携","/通知連携を教えて","/通知連携 について","/通知連携\n説明"]) {
    assert.equal(await handle(event(text),true),false);
  }
  assert.equal(await handle(event("／通知連携"),true),true);
  assert.match(replies.at(-1),/招待制/);
  await handle(claim,true);
  assert.equal(await pilot.eligible(a),true);
  await handle(event("/通知連携"),true);
  assert.match(replies.at(-1),/登録済み.*まだ利用できません/);
  assert.ok(!replies.join("").includes(key));
});
test("production and staging invite records remain separate and survive service restart",async()=>{
  const tabs=new Map();
  const spreadsheets={
    get:async()=>({data:{sheets:[...tabs.keys()].map(title=>({properties:{title}}))}}),
    batchUpdate:async({requestBody})=>tabs.set(requestBody.requests[0].addSheet.properties.title,[]),
    values:{
      get:async({range})=>({data:{values:[tabs.get(range.split("!")[0])]}}),
      update:async({range,requestBody})=>tabs.set(range.split("!")[0],requestBody.values[0]),
    },
  };
  const create=(env)=>createPilot({generate:()=>key,store:createNotificationStore({
    getSpreadsheet:()=>"fake",getClient:()=>({spreadsheets}),getEnv:()=>env,
    tabPrefix:"notification_invite_pilot",magic:"notification-invite-v1",initial:empty,validate:valid,
  })});
  assert.equal((await create("production").status()).state,"empty");
  assert.equal(tabs.size,0);
  await create("production").issue();
  assert.equal(await create("staging").claim(a,key),false);
  assert.equal(await create("production").claim(a,key),true);
  assert.equal(await create("production").eligible(a),true);
  assert.equal(await create("staging").eligible(a),false);
});
test("invite page is private, origin-protected, and displays the key only upon issuance", async(t)=>{
  const {pilot}=fixture();
  const old={BASIC_USER:process.env.BASIC_USER,BASIC_PASS:process.env.BASIC_PASS,
    HANDOFF_PUBLIC_URL:process.env.HANDOFF_PUBLIC_URL};
  process.env.BASIC_USER="test"; process.env.BASIC_PASS="invite";
  const app=express(); app.use("/operator/notifications/invites",basicAuth,createInviteUi(pilot));
  const server=app.listen(0,"127.0.0.1"); await once(server,"listening");
  const origin="http://127.0.0.1:"+server.address().port;
  process.env.HANDOFF_PUBLIC_URL=origin;
  t.after(()=>{server.close();for(const [k,v] of Object.entries(old)){if(v===undefined)delete process.env[k];else process.env[k]=v;}});
  const url=origin+"/operator/notifications/invites";
  const authorization="Basic "+Buffer.from("test:invite").toString("base64");
  assert.equal((await fetch(url)).status,401);
  assert.equal((await fetch(url+"/issue",{method:"POST",headers:{authorization,origin:"https://unrelated.example"}})).status,403);
  const issue=await fetch(url+"/issue",{method:"POST",headers:{authorization,origin}});
  assert.equal(issue.status,200);
  assert.equal(issue.headers.get("cache-control"),"no-store");
  assert.match(await issue.text(),new RegExp("/通知招待 "+key));
  const view=await fetch(url,{headers:{authorization}});
  const html = await view.text();
  assert.ok(!html.includes(key));
  const link = '<a href="/operator/notifications/invites"';
  const menu = (page)=>page.match(/<nav aria-label="全画面メニュー">([\s\S]*?)<\/nav>/)?.[1];
  assert.ok(menu(frame("相談対応", "", "home")).includes(link + '>通知連携の招待</a>'));
  assert.ok(menu(html).includes(link + ' aria-current="page">通知連携の招待</a>'));
});
