"use strict";
const express=require("express");
const {createHash,randomBytes,timingSafeEqual}=require("node:crypto");
const {esc}=require("../views/operator");
const MCP="/api/notifications/monitor/mcp", AUTH="/oauth/line-notify";
const META="/.well-known/oauth-protected-resource"+MCP;
const CLIENT="https://chatgpt.com/oauth/client.json";
const CALLBACK="https://chatgpt.com/connector_platform_oauth_redirect";
const SCOPE="line:notify";
const BROWSER_COOKIE="__Secure-line-notify-flow";
const VERSIONS=["2025-11-25","2025-06-18","2025-03-26"];
const oauthValue=/^[A-Za-z0-9_-]{43}$/;
const pkceVerifier=/^[A-Za-z0-9._~-]{43,128}$/;
const random=()=>randomBytes(32).toString("base64url");
const digest=v=>createHash("sha256").update(v).digest("base64url");
const test=(p,value)=>typeof value==="string" && p.test(value);

function createMonitorMcp(service,{
  issuer=process.env.RENDER_EXTERNAL_URL || "https://voice-ai-dashboard.onrender.com",
  now=Date.now,
}={}) {
  issuer=new URL(issuer).origin;
  const audience=issuer+MCP, noStore=(_req,res,next)=>{res.set("Cache-Control","no-store");next();};
  const router=express.Router(), pending=new Map(), codes=new Map();
  const save=(map,key,value)=>{
    const at=now();
    for(const [k,v] of map) if(v.exp<=at) map.delete(k);
    if(map.size>=500) return false;
    map.set(key,value);
    return true;
  };
  const take=(map,key)=>test(oauthValue,key) && map.get(key)?.exp>now() ? map.get(key) : null;
  const status=(res,code=401)=>res.set("WWW-Authenticate",
    `Bearer resource_metadata="${issuer+META}", scope="${SCOPE}"`).sendStatus(code);
  const error=(res,code="invalid_request",http=400)=>res.status(http).json({error:code});
  const sendTool={
    name:"send_line_notification",
    title:"自分のLINEに通知を送る",
    description:"利用者が明示的に希望した場合にのみ、連携済みの本人のLINEに短い作業完了通知を送ります。相手やグループは指定できません。",
    inputSchema:{type:"object",properties:{message:{type:"string",minLength:1,maxLength:500}},required:["message"],additionalProperties:false},
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:true},
    _meta:{securitySchemes:[{type:"oauth2",scopes:[SCOPE]}]},
  };
  router.get(META,noStore,(_req,res)=>res.json({resource:audience,authorization_servers:[issuer],scopes_supported:[SCOPE],bearer_methods_supported:["header"]}));
  router.get("/.well-known/oauth-authorization-server",noStore,(_req,res)=>res.json({
    issuer,authorization_response_iss_parameter_supported:true,
    authorization_endpoint:issuer+AUTH+"/authorize",token_endpoint:issuer+AUTH+"/token",
    client_id_metadata_document_supported:true,token_endpoint_auth_methods_supported:["none"],
    response_types_supported:["code"],grant_types_supported:["authorization_code"],
    code_challenge_methods_supported:["S256"],scopes_supported:[SCOPE],
  }));
  const openBrowserCookie = req => (req.get("cookie") || "").split(";").map(v=>v.trim())
    .find(v=>v.startsWith(BROWSER_COOKIE+"="))?.slice(BROWSER_COOKIE.length+1);
  const pageHeaders = res => res.set({
    // The form stays same-origin; Chrome can otherwise send a null Origin for POST.
    "Content-Security-Policy":`default-src 'none'; form-action 'self' ${CALLBACK}; frame-ancestors 'none'; base-uri 'none'`,
    "Referrer-Policy":"same-origin",
    "X-Content-Type-Options":"nosniff",
  });
  function formProblem(res,detail,http) {
    return pageHeaders(res).status(http).send(`<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>接続をやり直す</title></head>
    <body><main><h1>接続をやり直してください</h1><p>${esc(detail)}</p>
    <p>このページを再読み込みせず、ChatGPTの「ChatGPT–LINE連携」から接続を開き直してください。プラグインの作り直しは不要です。</p></main></body></html>`);
  }
  async function form(res,id,warning="",http=200) {
    let limit=null;
    try { limit=await service.trialLimit(); } catch {}
    const quota=Number.isSafeInteger(limit) ? "通知の上限は試用期間中に合計"+limit+"通です。" : "送信は管理画面で設定された試用上限に従います。";
    return pageHeaders(res).status(http).send(`<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>ChatGPT–LINE連携</title></head>
    <body><main><h1>自分のLINEをChatGPTに接続</h1><p>すでにモニター登録したLINEから、公式アカウントに「/通知接続」と送ってください。</p>
    <p>ここで承認すると、ChatGPTからあなた自身のLINEに通知を送ることを許可します。${esc(quota)}</p>
    ${warning?`<p role="alert">${esc(warning)}</p>`:""}
    <form method="post" action="${AUTH}/authorize"><input type="hidden" name="flow" value="${esc(id)}">
    <label>LINEに届いた接続コード <input name="pair" type="password" autocomplete="off" required maxlength="32" pattern="[0-9a-f]{32}"></label>
    <button type="submit">許可して接続する</button></form></main></body></html>`);
  }
  function callback(res,flow,fields) {
    const dest=new URL(CALLBACK);
    dest.searchParams.set("iss",issuer);
    for(const [k,v] of Object.entries(fields)) dest.searchParams.set(k,v);
    if(flow.state) dest.searchParams.set("state",flow.state);
    return res.set("Referrer-Policy","no-referrer").redirect(303,dest.href);
  }
  router.get(AUTH+"/authorize",noStore,(req,res)=>{
    const q=req.query;
    if(q.client_id!==CLIENT || q.redirect_uri!==CALLBACK) return error(res,"invalid_client");
    if(q.response_type!=="code" || q.resource!==audience || (q.scope!==SCOPE && q.scope!==undefined) ||
       q.code_challenge_method!=="S256" || !test(oauthValue,q.code_challenge) ||
       typeof q.state!=="string" || !q.state || q.state.length>1024)
      return callback(res,{state:typeof q.state==="string"?q.state.slice(0,1024):""},{error:"invalid_request"});
    const id=random(), existing=openBrowserCookie(req);
    const browser=test(oauthValue,existing)?existing:random();
    if(!save(pending,id,{challenge:q.code_challenge,state:q.state,exp:now()+10*60000,tries:0,browser:digest(browser)}))
      return error(res,"temporarily_unavailable",503);
    res.cookie(BROWSER_COOKIE,browser,{httpOnly:true,secure:true,sameSite:"lax",path:AUTH,maxAge:11*60000});
    return form(res,id);
  });
  router.post(AUTH+"/authorize",noStore,async(req,res)=>{
    const id=req.body?.flow, flow=take(pending,id);
    const origin=req.get("origin"), site=req.get("sec-fetch-site"), browser=openBrowserCookie(req);
    const sameBrowser=flow && test(oauthValue,browser) && timingSafeEqual(Buffer.from(flow.browser),Buffer.from(digest(browser)));
    // An opaque/missing Origin is accepted only for a browser-verified same-origin form and its own flow cookie.
    const samePage=origin===issuer || ((!origin || origin==="null") && site==="same-origin" && sameBrowser);
    if(!samePage || (site && site!=="same-origin"))
      return formProblem(res,"接続画面と同じブラウザからの送信であることを確認できませんでした。",403);
    if(!flow) return formProblem(res,"接続画面の有効時間が切れたか、すでに処理された可能性があります。",400);
    if(flow.busy) return formProblem(res,"直前の接続操作を処理中です。ChatGPTで接続状態をご確認ください。",409);
    flow.busy=true;
    try {
      const subject=await service.usePair(req.body?.pair);
      if(!subject) {
        if(++flow.tries>=6) {
          pending.delete(id);
          return callback(res,flow,{error:"access_denied"});
        }
        return form(res,id,"接続コードを確認できませんでした。最新のコードを入力してください。",400);
      }
      pending.delete(id);
      const code=random();
      return save(codes,digest(code),{challenge:flow.challenge,subject,exp:now()+60000})
        ? callback(res,flow,{code}) : callback(res,flow,{error:"temporarily_unavailable"});
    } catch { return callback(res,flow,{error:"temporarily_unavailable"}); }
    finally { flow.busy=false; }
  });
  router.post(AUTH+"/token",noStore,async(req,res)=>{
    const b=req.body||{};
    if(b.client_id!==CLIENT || b.client_secret || b.client_assertion || req.get("authorization"))
      return error(res,"invalid_client",401);
    if(b.grant_type!=="authorization_code") return error(res,"unsupported_grant_type");
    if(b.resource!==audience || b.redirect_uri!==CALLBACK ||
       !test(oauthValue,b.code) || !test(pkceVerifier,b.code_verifier)) return error(res,"invalid_grant");
    const key=digest(b.code), grant=take(codes,key);
    if(!grant || !timingSafeEqual(Buffer.from(digest(b.code_verifier)),Buffer.from(grant.challenge))) return error(res,"invalid_grant");
    codes.delete(key);
    try {
      const access=await service.grant(grant.subject,audience);
      if(!access) return error(res,"invalid_grant");
      return res.json({access_token:access.value,token_type:"Bearer",scope:SCOPE,expires_in:access.expiresIn});
    } catch { return error(res,"temporarily_unavailable",503); }
  });
  router.all(MCP,noStore,async(req,res)=>{
    const from=req.get("origin");
    if(from && from!==issuer && from!=="https://chatgpt.com") return res.sendStatus(403);
    const token=req.get("authorization")?.match(/^Bearer ([A-Za-z0-9_-]{43})$/i)?.[1];
    if(!token) return status(res);
    try {
      const auth=await service.status(token,audience);
      if(!auth) return status(res);
      if(req.method!=="POST") return res.set("Allow","POST").sendStatus(405);
      const request=req.body, version=req.get("MCP-Protocol-Version");
      if(version && !VERSIONS.includes(version)) return res.sendStatus(400);
      if(!request || request.jsonrpc!=="2.0" || typeof request.method!=="string") return res.sendStatus(400);
      if(!Object.hasOwn(request,"id")) return res.sendStatus(202);
      if(typeof request.id!=="string" && !Number.isSafeInteger(request.id)) return res.sendStatus(400);
      const rpc=(result)=>res.json({jsonrpc:"2.0",id:request.id,result});
      const rpcError=(code,message)=>res.json({jsonrpc:"2.0",id:request.id,error:{code,message}});
      switch(request.method) {
        case "initialize": return rpc({
          protocolVersion:VERSIONS.includes(request.params?.protocolVersion)?request.params.protocolVersion:VERSIONS[0],
          capabilities:{tools:{}},serverInfo:{name:"line-notification-pilot",version:"1.0.0"},
        });
        case "ping": return rpc({});
        case "tools/list": return rpc({tools:[sendTool]});
        case "tools/call": {
          const args=request.params?.arguments;
          if(request.params?.name!==sendTool.name || !args || Object.keys(args).length!==1 || typeof args.message!=="string")
            return rpcError(-32602,"The only input is message.");
          const outcome=await service.send(token,audience,args.message,String(request.id));
          const sentences={
            accepted:"LINEが通知を受け付けました。端末への到着はLINEでご確認ください。",
            unconfirmed:"LINEの受付を確認できません。二重送信防止のため、自動で再送しません。",
            limit:"試用期間の上限"+(Number.isSafeInteger(outcome.limit)?outcome.limit+"通":"")+"に達しました。送信していません。",
            expired:"試用の利用期限を過ぎています。送信していません。",
            unauthorized:"LINE連携が無効です。送信していません。",
            invalid:"通知文を1〜500文字で指定してください。",
          };
          const remaining=Number.isInteger(outcome.remaining)?"（残り "+outcome.remaining+" 通）":"";
          return rpc({content:[{type:"text",text:(sentences[outcome.state]||"送信を確認できません。")+remaining}],
            isError:outcome.state!=="accepted"});
        }
        default:return rpcError(-32601,"Method not found");
      }
    } catch { return res.sendStatus(503); }
  });
  return router;
}
module.exports={createMonitorMcp,MCP,META,AUTH,CLIENT,CALLBACK,SCOPE};
