"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {once}=require("node:events");
const {createHash}=require("node:crypto");
const express=require("express");
const {empty,createPilot,recipientFingerprint}=require("../notifications/invitePilot");
const {createMonitorDelivery,connectionCommand}=require("../notifications/monitorDelivery");
const {createMonitorMcp,MCP,META,AUTH,CLIENT,CALLBACK,SCOPE}=require("../routes/monitorMcp");
const A="U"+"a".repeat(32),B="U"+"b".repeat(32);
function fixture() {
  let now=Date.parse("2027-01-03T03:00Z"), n=0;
  const state=empty(), store={inspect:async fn=>fn(state),transact:async fn=>fn(state).value};
  const pilot=createPilot({store,now:()=>now,generate:()=>String(++n).padStart(32,"0")});
  const delivered=[];
  const service=createMonitorDelivery({store,now:()=>now,secret:()=>"test-only-secret",deliver:async(id,text,key)=>{
    delivered.push({id,text,key});
    return text!=="simulate failure";
  }});
  return {state,pilot,service,delivered,advance:(ms)=>{now+=ms;}};
}
async function enroll(pilot,id) {
  const result=await pilot.issue(id);
  assert.equal(await pilot.finishDelivery(result.id,true),true);
  assert.equal(await pilot.claim(id,result.key),true);
  return result.id;
}
const issuer="https://test.example",audience=issuer+MCP;
async function getAccess(service,id) {
  const p=await service.issuePair(id);
  assert.equal(p.state,"ready");
  const subject=await service.usePair(p.code);
  assert.ok(subject);
  assert.equal(await service.usePair(p.code),null);
  return (await service.grant(subject,audience)).value;
}
test("monitor delivery is bound to signed LINE registration and counts at most 20 total",async()=>{
  const {pilot,service,state,delivered,advance}=fixture();
  assert.equal((await service.issuePair(A)).state,"not_registered");
  const slot=await enroll(pilot,A);
  await enroll(pilot,B);
  assert.equal((await service.issuePair(A)).state,"unavailable");
  assert.equal(await pilot.changeDeadline("2027-01-04T12:05"),true);
  const access=await getAccess(service,A), second=await getAccess(service,B);
  assert.equal(await service.status(access,"https://other.invalid"),null);
  assert.equal((await service.send("invalid",audience,"text","1")).state,"unauthorized");
  assert.equal((await service.send(access,audience,"simulate failure","1")).state,"unconfirmed");
  assert.equal((await service.send(access,audience,"simulate failure","2")).duplicate,true);
  const burst=await Promise.all(Array.from({length:21},(_,i)=>service.send(access,audience,"テスト "+i,String(i+3))));
  assert.equal(burst.filter(v=>v.state==="accepted").length,19);
  assert.equal(delivered.length,20);
  assert.ok(delivered.every(x=>x.id===A));
  assert.equal((await service.status(second,audience)).remaining,20);
  assert.equal((await service.status(access,audience)).remaining,0);
  assert.ok(!JSON.stringify(state).includes(access));
  assert.ok(!JSON.stringify(state).includes(A));
  assert.ok(!JSON.stringify(state).includes("simulate failure"));
  assert.ok(await pilot.clear(slot));
  assert.equal(await service.status(access,audience),null);
  await enroll(pilot,A);
  const reopened=await getAccess(service,A);
  assert.equal((await service.send(reopened,audience,"another","100")).state,"limit");
  advance(86400000+5*60000);
  assert.equal((await service.send(second,audience,"date ended","101")).state,"unauthorized");
  assert.equal(delivered.length,20);
});
test("only signed direct LINE chat can ask for a connection code",async()=>{
  const {pilot,service,state}=fixture(), replies=[];
  await enroll(pilot,A);await pilot.changeDeadline("2027-01-03T18:30");
  const handler=connectionCommand(service,async(_token,m)=>replies.push(m[0].text));
  const evt={type:"message",message:{type:"text",text:"／通知接続"},source:{type:"user",userId:A},replyToken:"test"};
  assert.equal(await handler(evt,false),true);
  await handler({...evt,source:{...evt.source,type:"group"}},true);
  assert.equal(replies.length,0);
  assert.equal(await handler(evt,true),true);
  const code=replies[0].trim().split("\n").at(-1);
  assert.match(code,/^[0-9a-f]{32}$/);
  assert.ok(!JSON.stringify(state).includes(code));
});
test("ChatGPT OAuth with PKCE and streamable HTTP can send only to its own LINE",async(t)=>{
  const {pilot,service,delivered}=fixture();
  await enroll(pilot,A);await enroll(pilot,B);await pilot.changeDeadline("2027-01-03T18:30");
  const pair=(await service.issuePair(A)).code;
  const app=express();
  app.use(express.urlencoded({extended:false}));app.use(express.json());
  app.use(createMonitorMcp(service,{issuer}));
  const server=app.listen(0,"127.0.0.1");await once(server,"listening");t.after(()=>server.close());
  const site="http://127.0.0.1:"+server.address().port;
  const post=(path,fields,headers={})=>fetch(site+path,{method:"POST",body:new URLSearchParams(fields),redirect:"manual",headers});
  const bare=await fetch(site+MCP);
  assert.equal(bare.status,401);assert.match(bare.headers.get("www-authenticate"),/resource_metadata/);
  const meta=await (await fetch(site+META)).json();
  assert.equal(meta.resource,audience);
  const verifier="p".repeat(50),challenge=createHash("sha256").update(verifier).digest("base64url");
  const q=new URLSearchParams({client_id:CLIENT,redirect_uri:CALLBACK,response_type:"code",resource:audience,scope:SCOPE,code_challenge_method:"S256",code_challenge:challenge,state:"client-state"});
  const other=new URLSearchParams(q);other.set("redirect_uri","https://elsewhere.invalid/");
  assert.equal((await fetch(site+AUTH+"/authorize?"+other,{redirect:"manual"})).status,400);
  const page=await (await fetch(site+AUTH+"/authorize?"+q)).text(), flow=page.match(/name="flow" value="([^"]+)"/)[1];
  assert.equal((await post(AUTH+"/authorize",{flow,pair},{origin:"https://elsewhere.invalid"})).status,400);
  const approved=await post(AUTH+"/authorize",{flow,pair},{origin:issuer});
  assert.equal(approved.status,303);
  const redirect=new URL(approved.headers.get("location"));
  assert.equal(redirect.origin+redirect.pathname,CALLBACK);
  assert.equal(redirect.searchParams.get("state"),"client-state");
  assert.equal(redirect.searchParams.get("iss"),issuer);
  const tokenRequest={client_id:CLIENT,grant_type:"authorization_code",code:redirect.searchParams.get("code"),code_verifier:verifier,redirect_uri:CALLBACK,resource:audience};
  assert.equal((await post(AUTH+"/token",{...tokenRequest,resource:"https://elsewhere.invalid"})).status,400);
  assert.equal((await post(AUTH+"/token",{...tokenRequest,code_verifier:"x".repeat(50)})).status,400);
  const swapped=await post(AUTH+"/token",tokenRequest);assert.equal(swapped.status,200);
  const access=(await swapped.json()).access_token;
  assert.equal((await post(AUTH+"/token",tokenRequest)).status,400);
  const call=(method,params,id=1)=>fetch(site+MCP,{method:"POST",
    headers:{authorization:"Bearer "+access,"content-type":"application/json",accept:"application/json, text/event-stream"},
    body:JSON.stringify({jsonrpc:"2.0",id,method,params})}).then(r=>r.json());
  assert.equal((await call("initialize",{protocolVersion:"2025-11-25"})).result.protocolVersion,"2025-11-25");
  assert.equal((await call("tools/list",{})).result.tools[0].name,"send_line_notification");
  assert.equal((await call("tools/call",{name:"send_line_notification",arguments:{message:"通知",recipient:B}})).error.code,-32602);
  const success=await call("tools/call",{name:"send_line_notification",arguments:{message:"通知"}});
  assert.equal(success.result.isError,false);
  assert.deepEqual(delivered.map(x=>x.id),[A]);
  assert.equal(recipientFingerprint(delivered[0].id),recipientFingerprint(A));
});
