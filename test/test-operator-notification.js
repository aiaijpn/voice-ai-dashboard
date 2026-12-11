"use strict";
const { test }=require("node:test");
const assert=require("node:assert/strict");
const express=require("express");
const { createOneShotNotifier,digest }=require("../notifications/oneShot");
const { purpose, consumeCommand }=require("../notifications/operatorTest");
const { createNotificationApi }=require("../routes/operatorNotification");
const owner="U"+"1".repeat(32);
const stranger="U"+"2".repeat(32);
const token="a".repeat(64);
const proof=digest(token);
const msg="コウメイ君からのテスト通知です";
const epoch=1780000000000;
const event=(id=owner,src="user",time=epoch)=>({type:"message",timestamp:time,source:{type:src,userId:id},message:{type:"text",text:"通知許可 "+proof}});
test("送信先固定・署名済み本人の許可・URLだけでは送れない・同時実行も1回",async()=>{
  const pushed=[];
  let release;
  const port=new Promise(resolve=>{release=resolve;});
  const service=createOneShotNotifier({recipient:()=>owner,messages:{[purpose]:msg},now:()=>epoch,
    deliver:async (value)=>{pushed.push(value);await port;return true;}});
  assert.equal(await service.send(token,purpose),"awaiting_approval");
  assert.equal(consumeCommand(event(),false,service.authorize),true);
  assert.equal(consumeCommand(event(stranger),true,service.authorize),true);
  assert.equal(consumeCommand(event(owner,"group"),true,service.authorize),true);
  assert.equal(consumeCommand(event(owner,"user",epoch-301000),true,service.authorize),true);
  assert.equal(await service.send(token,purpose),"awaiting_approval");
  assert.equal(pushed.length,0);
  assert.equal(consumeCommand(event(),true,service.authorize),true);
  assert.equal(service.status(token,purpose),"ready");
  assert.equal(service.status(proof,purpose),"awaiting_approval");
  const first=service.send(token,purpose);
  assert.equal(await service.send(token,purpose),"sending");
  release();
  assert.equal(await first,"accepted");
  assert.equal(consumeCommand(event(),true,service.authorize),true);
  assert.equal(await service.send(token,purpose),"accepted");
  assert.equal(pushed.length,1);
  assert.deepEqual({recipient:pushed[0].recipient,text:pushed[0].text},{recipient:owner,text:msg});
  assert.match(pushed[0].retryKey,/^[0-9a-f-]{36}$/);
});
test("HTTPブラウザログインではなく承認済みBearer。任意宛先・文言を受け付けず、失敗でも再送しない",async()=>{
  let at=epoch, attempts=0;
  const service=createOneShotNotifier({recipient:()=>owner,messages:{[purpose]:msg},now:()=>at,deliver:async()=>{attempts++;return false;}});
  const app=express();app.use(express.json());app.use("/api/notifications",createNotificationApi(service));
  const s=app.listen(0);
  const url="http://127.0.0.1:"+s.address().port+"/api/notifications/self-test";
  const fetchState=async(method="GET",selected=token,body)=>{
    const r=await fetch(url,{method,headers:{Authorization:"Bearer "+selected,...(body?{"Content-Type":"application/json"}:{})},body:body?JSON.stringify(body):undefined});
    assert.equal(r.headers.get("cache-control"),"no-store");
    return [r.status,(await r.json()).state];
  };
  try{
    assert.deepEqual(await fetchState("GET","wrong"),[401,"invalid"]);
    assert.deepEqual(await fetchState(),[403,"awaiting_approval"]);
    consumeCommand(event(),true,service.authorize);
    assert.deepEqual(await fetchState(),[200,"ready"]);
    assert.deepEqual(await fetchState("POST",token,{recipient:stranger,text:"任意の送信"}),[400,"unexpected_body"]);
    assert.deepEqual(await fetchState("POST"),[502,"not_confirmed"]);
    assert.deepEqual(await fetchState("POST"),[502,"not_confirmed"]);
    assert.equal(attempts,1);
    const laterToken="b".repeat(64);
    assert.equal(service.authorize({proof:digest(laterToken),actor:owner,issuedAt:at,purpose}),true);
    at+=1200001;
    assert.deepEqual(await fetchState("POST",laterToken),[410,"expired"]);
    assert.equal(attempts,1);
  } finally { await new Promise(resolve=>s.close(resolve)); }
});
