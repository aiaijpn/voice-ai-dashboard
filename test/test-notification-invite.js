"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const {once} = require("node:events");
const {createHash} = require("node:crypto");
const vm = require("node:vm");
const express = require("express");
const {empty,valid,createPilot,commandHandler,parseDeadline,deadlineInput} = require("../notifications/invitePilot");
const {createInviteUi} = require("../routes/notificationInvite");
const {createNotificationStore} = require("../repositories/operatorNotificationRepository");
const {keyOf} = require("../repositories/operatorContacts");
const basicAuth = require("../middleware/basicAuth");
const {frame} = require("../views/operator");
const a="U"+"a".repeat(32), b="U"+"b".repeat(32), key="c".repeat(32);
function memory(state=empty()) {
  return {state, inspect:async fn=>fn(state),transact:async fn=>fn(state).value};
}
function fixture(initial) {
  let now=100, index=0;
  const store=memory(initial),pilot=createPilot({store,now:()=>now,generate:()=>index++===0?key:String(index).padStart(32,"0")});
  return {pilot,store,advance:(ms)=>{now+=ms;}};
}
test("five simultaneous invites, 72-hour expiration, no raw key stored",async()=>{
  const {pilot,store,advance}=fixture();
  assert.equal((await pilot.status()).available,5);
  const issued=await Promise.all(Array.from({length:5},()=>pilot.issue()));
  assert.equal(new Set(issued.map(x=>x.key)).size,5);
  assert.equal(issued[0].key,key);
  assert.equal(issued[0].until,259200100);
  assert.equal(valid(store.state),true);
  assert.ok(!JSON.stringify(store.state).includes(key));
  assert.equal((await pilot.issue()).state,"full");
  advance(259199999);
  assert.equal((await pilot.status()).available,0);
  advance(1);
  assert.equal(await pilot.claim(a,key),false);
  assert.equal((await pilot.status()).available,5);
  assert.equal((await pilot.issue()).state,"issued");
});
test("one user per key, and individual revocation leaves other participants intact",async()=>{
  const {pilot,store}=fixture();
  const first=await pilot.issue(), second=await pilot.issue();
  assert.equal(await pilot.claim(a,"f".repeat(32)),false);
  assert.deepEqual(await Promise.all([pilot.claim(a,key),pilot.claim(b,key)]),[true,false]);
  assert.equal(await pilot.claim(a,second.key),true);
  assert.equal(await pilot.claim(b,second.key),true);
  assert.equal(await pilot.eligible(a),true);
  assert.equal(await pilot.eligible(b),true);
  assert.equal((await pilot.status()).available,3);
  assert.ok(!JSON.stringify(store.state).includes(a));
  assert.equal(await pilot.clear("not-an-id"),false);
  assert.equal(await pilot.clear(first.id),true);
  assert.equal(await pilot.eligible(a),false);
  assert.equal(await pilot.eligible(b),true);
  assert.equal(await pilot.claim(a,key),false);
  assert.equal((await pilot.status()).available,4);
});
test("legacy pending invite retains its original deadline and existing enrollment survives migration",async()=>{
  const digest=s=>createHash("sha256").update(s).digest("hex");
  const pending={pending:{hash:digest(key),until:86400100},member:null};
  assert.equal(valid(pending),true);
  const old=fixture(pending);
  assert.equal((await old.pilot.status()).entries[0].until,86400100);
  assert.equal(await old.pilot.claim(a,key),true);
  assert.equal(await old.pilot.eligible(a),true);
  const enrolled={pending:null,member:digest(a)};
  assert.equal(valid(enrolled),true);
  const next=fixture(enrolled);
  assert.equal((await next.pilot.status()).available,4);
  assert.equal(await next.pilot.eligible(a),true);
  const issued=await next.pilot.issue();
  assert.equal(valid(enrolled),true);
  assert.equal(await next.pilot.claim(b,issued.key),true);
  assert.equal(await next.pilot.eligible(a),true);
  assert.equal(await next.pilot.eligible(b),true);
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
  assert.match(replies.at(-1),/^【ChatGPT–LINE連携】/);
  assert.match(replies.at(-1),/モニター登録済み[\s\S]*試用の利用期限：未設定[\s\S]*合計20通[\s\S]*現在は利用できません/);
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
  assert.equal((await create("production").status()).available,5);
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
  const app=express(); app.use(express.urlencoded({extended:false}));
  app.use("/operator/notifications/invites",basicAuth,createInviteUi(pilot,{book:{list:async()=>[]}}));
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
  const expiryUrl=url+"/trial-deadline";
  const dateBody=new URLSearchParams({deadline:"2027-01-03T18:15"});
  const postDate=(headers,body=dateBody)=>fetch(expiryUrl,{method:"POST",headers,body,redirect:"manual"});
  assert.equal((await postDate({origin})).status,401);
  assert.equal((await postDate({authorization,origin:"https://unrelated.example"})).status,403);
  assert.match((await postDate({authorization,origin},new URLSearchParams({deadline:"2027-02-30T18:15"}))).headers.get("location"),/deadline_invalid/);
  assert.match((await postDate({authorization,origin})).headers.get("location"),/deadline_saved#invite-trial-settings/);
  const view=await fetch(url,{headers:{authorization}});
  const html = await view.text();
  assert.ok(!html.includes(key));
  assert.match(html,/使用中 1 \/ 5 枠/);
  assert.match(html,/name="deadline" value="2027-01-03T18:15"/);
  assert.match(html,/2027年1月3日 18:15/);
  assert.match(html,/name="limit"[^>]+value="20"/);
  const postLimit=(value,headers)=>fetch(url+"/trial-limit",{method:"POST",headers,body:new URLSearchParams({limit:value}),redirect:"manual"});
  assert.equal((await postLimit("50",{origin})).status,401);
  assert.equal((await postLimit("50",{authorization,origin:"https://unrelated.example"})).status,403);
  for(const bad of ["0","-2","1.5","9007199254740992"])
    assert.match((await postLimit(bad,{authorization,origin})).headers.get("location"),/limit_invalid/);
  assert.match((await postLimit("50",{authorization,origin})).headers.get("location"),/limit_saved#invite-trial-settings/);
  assert.match(await (await fetch(url,{headers:{authorization}})).text(),/name="limit"[^>]+value="50"/);
  assert.deepEqual(await pilot.trialStatus(),{deadline:Date.parse("2027-01-03T18:15:00+09:00"),expired:false,limit:50});
  const [{id}] = (await pilot.status()).entries;
  assert.ok(html.includes(url.split(origin)[1]+"/clear/"+id));
  assert.equal((await fetch(url+"/clear/"+id,{method:"POST",headers:{authorization,origin:"https://unrelated.example"}})).status,403);
  assert.equal((await fetch(url+"/clear/"+id,{method:"POST",headers:{authorization,origin},redirect:"manual"})).status,303);
  assert.equal((await pilot.status()).available,5);
  const link = '<a href="/operator/notifications/invites"';
  const menu = (page)=>page.match(/<nav aria-label="全画面メニュー">([\s\S]*?)<\/nav>/)?.[1];
  assert.ok(menu(frame("相談対応", "", "home")).includes(link + '>通知連携の招待</a>'));
  assert.ok(menu(html).includes(link + ' aria-current="page">通知連携の招待</a>'));
});

test("target-bound invite survives timeout but a second request cannot resend",async()=>{
  const {pilot,store,advance}=fixture();
  const issued=await pilot.issue(a);
  assert.equal(await pilot.claim(b,issued.key),false);
  assert.equal((await pilot.issue(a)).state,"already");
  assert.equal(await pilot.clear(issued.id),false);
  assert.equal(valid(store.state),true);
  assert.equal((await pilot.status()).entries[0].delivery,"sending");
  assert.ok(!JSON.stringify(store.state).includes(a));
  assert.ok(!JSON.stringify(store.state).includes(issued.key));
  advance(30001);
  assert.equal((await pilot.status()).entries[0].delivery,"uncertain");
  assert.equal((await pilot.issue(a)).state,"already");
  assert.equal(await pilot.claim(a,issued.key),true);
  assert.equal(await pilot.finishDelivery(issued.id,true),true);
  assert.equal((await pilot.status()).entries[0].state,"enrolled");
  assert.equal((await pilot.status()).entries[0].delivery,"accepted");
});

test("invite UI sends one fixed private LINE invite, shows acceptance and enrollment, and keeps unknown outcomes visible",async(t)=>{
  const {pilot}=fixture(), deliveries=[];
  const env={BASIC_USER:process.env.BASIC_USER,BASIC_PASS:process.env.BASIC_PASS,
    HANDOFF_PUBLIC_URL:process.env.HANDOFF_PUBLIC_URL};
  process.env.BASIC_USER="test"; process.env.BASIC_PASS="invite";
  const people=[
    {userId:a,botId:"test-bot",alias:"選んだ相手"},
    {userId:b,botId:"test-bot",alias:"結果不明の相手"},
    {userId:"U"+"e".repeat(32),botId:"other-bot",alias:"他のBot"},
  ];
  const app=express();
  app.use(express.urlencoded({extended:false}));
  app.use("/operator/notifications/invites",basicAuth,createInviteUi(pilot,{
    book:{list:async()=>people},botId:()=>"test-bot",
    send:async(id,msg,options)=>{
      if(id===a) assert.ok((await pilot.status()).entries.some(e=>e.delivery==="sending"));
      deliveries.push({id,msg,options});
      if(id===b) throw Error("simulated timeout");
      return {success:true};
    },
  }));
  const server=app.listen(0,"127.0.0.1");await once(server,"listening");
  const origin="http://127.0.0.1:"+server.address().port;
  process.env.HANDOFF_PUBLIC_URL=origin;
  t.after(()=>{server.close();for(const [k,v] of Object.entries(env)){if(v===undefined)delete process.env[k];else process.env[k]=v;}});
  const base=origin+"/operator/notifications/invites";
  const authorization="Basic "+Buffer.from("test:invite").toString("base64");
  const get=async()=>await (await fetch(base,{headers:{authorization}})).text();
  const post=(body,headers={authorization,origin})=>fetch(base+"/send",{method:"POST",headers,body,redirect:"manual"});
  let page=await get();
  assert.match(page,/招待専用の画面/);
  assert.match(page,/選んだ相手/);
  assert.ok(!page.includes("他のBot"));
  assert.match(page,/<input type="checkbox" name="recipient"/);
  assert.doesNotMatch(page,/<input type="radio" name="recipient"/);
  assert.match(page,/invite-choice input\[type=checkbox\] \{width:20px;/);
  assert.match(page,/<strong>選んだ相手<\/strong>/);
  assert.ok(page.indexOf('id="invite-preview-title"') < page.indexOf('aria-label="招待先名簿"'));
  assert.ok(page.indexOf("モニターにご招待します。") < page.indexOf('aria-label="招待先名簿"'));
  const script = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)].find(x=>x[1].includes("invite-search"))[1];
  const boxes = ["選んだ相手","結果不明の相手"].map(label=>({name:"recipient",dataset:{label},checked:false}));
  const rows = boxes.map(b=>({textContent:b.dataset.label,querySelector:()=>b}));
  const events = {}, search = {value:"",addEventListener:(event,run)=>{events[event]=run;}};
  const emptyLabel = {}, pick = {}, sendButton = {};
  const fields = {
    "invite-send":{querySelectorAll:()=>rows,querySelector:()=>boxes.find(b=>b.checked),addEventListener:(name,fn)=>{events[name]=fn;}},
    "invite-search":search, "invite-no-match":emptyLabel, "invite-recipient-label":pick, "invite-submit":sendButton,
  };
  vm.runInNewContext(script,{document:{getElementById:id=>fields[id]}});
  assert.ok(rows.every(r=>!r.hidden));
  assert.equal(sendButton.disabled,true);
  boxes[0].checked=true; events.change({target:boxes[0]});
  assert.equal(pick.textContent,"選んだ相手");
  boxes[1].checked=true; events.change({target:boxes[1]});
  assert.equal(boxes[0].checked,false);
  assert.equal(pick.textContent,"結果不明の相手");
  assert.equal(sendButton.disabled,false);
  boxes[1].checked=false; events.change({target:boxes[1]});
  search.value="存在しない"; events.input();
  assert.equal(emptyLabel.hidden,false);
  search.value=""; events.input();
  assert.ok(rows.every(r=>!r.hidden));
  assert.equal(deliveries.length,0);
  const selected=new URLSearchParams({recipient:keyOf(people[0])});
  assert.equal((await post(selected,{origin})).status,401);
  assert.equal((await post(selected,{authorization,origin:"https://unrelated.example"})).status,403);
  assert.match((await post(new URLSearchParams({recipient:keyOf(people[2])}))).headers.get("location"),/result=invalid/);
  assert.match((await post(new URLSearchParams([["recipient",keyOf(people[0])],["recipient",keyOf(people[1])]]))).headers.get("location"),/result=invalid/);
  assert.equal(deliveries.length,0);
  const simultaneous=await Promise.all([post(selected),post(selected)]);
  assert.deepEqual(simultaneous.map(r=>r.headers.get("location").split("result=")[1].split("#")[0]).sort(),["accepted","already"]);
  assert.equal(deliveries.length,1);
  assert.equal(deliveries[0].id,a);
  assert.equal(deliveries[0].msg.length,1);
  assert.match(deliveries[0].msg[0].text,new RegExp("/通知招待 "+key+"$"));
  assert.match(deliveries[0].options.retryKey,/^[a-f0-9-]{36}$/);
  page=await get();
  assert.match(page,/参加待ち · LINE受付済み/);
  assert.ok(!page.includes(key));
  assert.equal(await pilot.claim(b,key),false);
  const consume=commandHandler({pilot,reply:async()=>{}});
  await consume({type:"message",message:{type:"text",text:"/通知招待 "+key},
    source:{type:"user",userId:a},replyToken:"fake"},true);
  assert.match(await get(),/登録済み · LINE受付済み/);
  const other=new URLSearchParams({recipient:keyOf(people[1])});
  assert.match((await post(other)).headers.get("location"),/result=uncertain/);
  assert.match(await get(),/参加待ち · LINE受付を確認できません/);
  assert.match((await post(other)).headers.get("location"),/result=already/);
  assert.deepEqual(deliveries.map(x=>x.id),[a,b]);
});


test("code-only reply registers the named recipient and answers with pilot terms",async()=>{
  const {pilot,advance}=fixture(), replies=[];
  const handle=commandHandler({pilot,reply:async(token, messages)=>{replies.push(messages[0].text);}});
  const event=(userId,text)=>({type:"message",message:{type:"text",text},source:{type:"user",userId},replyToken:"fake"});
  const direct=await pilot.issue(a), manual=await pilot.issue();
  assert.equal(await handle(event(a,"f".repeat(32)),true),false);
  assert.equal(replies.length,0);
  assert.equal(await handle(event(a,direct.key),false),true);
  assert.equal(replies.length,0);
  assert.equal(await handle(event(b,direct.key),true),true);
  assert.match(replies.at(-1),/^【ChatGPT–LINE連携】[\s\S]*利用できません/);
  assert.equal(await pilot.eligible(b),false);
  assert.equal(await pilot.eligible(a),false);
  await handle(event(b,manual.key),true);
  assert.match(replies.at(-1),/「\/通知招待」から始まる1行/);
  assert.equal(await pilot.eligible(b),false);
  assert.equal(await handle(event(a,direct.key),true),true);
  assert.equal(await pilot.eligible(a),true);
  assert.match(replies.at(-1),/^【ChatGPT–LINE連携】[\s\S]*モニター登録済み[\s\S]*試用の利用期限：未設定[\s\S]*合計20通[\s\S]*現在は利用できません/);
  assert.ok(!replies.join("").includes(direct.key));
  await handle(event(a,"/通知連携"),true);
  assert.match(replies.at(-1),/合計20通/);
  const expires=await pilot.issue(b);
  advance(72*60*60*1000);
  await handle(event(b,expires.key),true);
  assert.match(replies.at(-1),/有効期限/);
  assert.equal(await pilot.eligible(b),false);
});


test("fixed deadline is Japanese local time, shared in LINE, and expires at its exact minute",async()=>{
  const deadline="2026-12-20T18:30";
  const unix=Date.parse("2026-12-20T09:30:00Z");
  assert.equal(parseDeadline(deadline),unix);
  assert.equal(deadlineInput(unix),deadline);
  for(const bad of ["2026-02-30T18:30","2026-12-20T24:00","2026-12-20T18:30Z","",{},null]) {
    assert.equal(parseDeadline(bad),null);
  }
  let now=unix-60000;
  const store=memory(), pilot=createPilot({store,now:()=>now,generate:()=>key});
  const issued=await pilot.issue(a);
  assert.equal(issued.until,now+72*60*60*1000);
  assert.equal(await pilot.claim(a,issued.key),true);
  assert.equal(await pilot.changeDeadline("2026-12-20T18:29"),false);
  assert.equal(await pilot.changeDeadline(deadline),true);
  assert.equal(valid(store.state),true);
  const restarted=createPilot({store,now:()=>now});
  assert.deepEqual(await restarted.trialStatus(),{deadline:unix,expired:false,limit:20});
  const replies=[];
  const handle=commandHandler({pilot:restarted,reply:async(token,m)=>replies.push(m[0].text)});
  const query={type:"message",message:{type:"text",text:"/通知連携"},source:{type:"user",userId:a},replyToken:"fake"};
  await handle(query,true);
  assert.match(replies.at(-1),/試用の利用期限：2026年12月20日 18:30（日本時間）/);
  assert.match(replies.at(-1),/合計20通/);
  assert.doesNotMatch(replies.at(-1),/開始から72時間/);
  now=unix;
  assert.equal((await restarted.trialStatus()).expired,true);
  await handle(query,true);
  assert.match(replies.at(-1),/利用期限は終了しました。/);
});
