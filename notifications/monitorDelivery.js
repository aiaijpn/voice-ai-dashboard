"use strict";
const {createHash,createCipheriv,createDecipheriv,randomBytes,randomUUID} = require("node:crypto");
const {recipientFingerprint,effectiveTrialLimit} = require("./invitePilot");
const ID = /^U[0-9a-f]{32}$/i, TOKEN = /^[A-Za-z0-9_-]{43}$/, PAIR = /^[0-9a-f]{32}$/;
const hash = (text) => createHash("sha256").update(text).digest("hex");
const token = () => randomBytes(32).toString("base64url");
const pair = () => randomBytes(16).toString("hex");
const scope = "line:notify";
const attemptsFor = (state,row) => {
  const history=state.monitorAttempts?.[row.member];
  if (history===undefined) return [];
  if (!Array.isArray(history)) throw Error("Invalid monitor send history");
  return history;
};
const details = (state,row) => ({
  deadline:state.trialDeadline || null,
  limit:effectiveTrialLimit(state),
  remaining:Math.max(0,effectiveTrialLimit(state)-attemptsFor(state,row).length),
});
function createMonitorDelivery({store,deliver,secret=()=>process.env.LINE_CHANNEL_SECRET?.trim(),now=Date.now}) {
  function cipherKey() {
    const value = secret();
    if (!value) throw Error("Missing LINE secret");
    return createHash("sha256").update("monitor-recipient-v1\0").update(value).digest();
  }
  function seal(userId) {
    const iv=randomBytes(12), c=createCipheriv("aes-256-gcm",cipherKey(),iv);
    const bytes=Buffer.concat([c.update(userId,"utf8"),c.final()]);
    return Buffer.concat([iv,c.getAuthTag(),bytes]).toString("base64url");
  }
  function unseal(value) {
    const bytes=Buffer.from(value,"base64url"), c=createDecipheriv("aes-256-gcm",cipherKey(),bytes.subarray(0,12));
    c.setAuthTag(bytes.subarray(12,28));
    const result=Buffer.concat([c.update(bytes.subarray(28)),c.final()]).toString("utf8");
    if (!ID.test(result)) throw Error("Invalid stored recipient");
    return result;
  }
  // Legacy single-monitor rows are converted by the invite repository on the next write.
  // A pending legacy/pilot row can never access sending because it has no member.
  const records = (state) => state.invites || (state.member ? [{id:hash("invite-slot:"+state.member).slice(0,16),
    hash:null,until:null,member:state.member}] : []);
  function findMember(state,id) {
    const canonical=recipientFingerprint(id), previous=hash(id);
    return records(state).find(r=>r.member && (r.member===canonical || r.member===previous));
  }
  function access(state,value,audience,at) {
    if (!TOKEN.test(value||"")) return null;
    const key=hash(value);
    return records(state).find(r=>r.member && r.monitorDelivery?.grant?.hash===key &&
      r.monitorDelivery.grant.audience===audience && r.monitorDelivery.grant.exp>at);
  }
  function save(state,entries) {
    state.invites=entries;
    delete state.member;
    delete state.pending;
  }
  const result=(value,changed=false)=>({value,changed});
  return {
    trialLimit:()=>store.inspect(state=>effectiveTrialLimit(state)),
    issuePair:(userId)=>store.transact(state=>{
      if (!ID.test(userId||"")) return result({state:"not_registered"});
      const entries=records(state), row=findMember(state,userId), at=now();
      if (!row) return result({state:"not_registered"});
      if (!state.trialDeadline || state.trialDeadline<=at) return result({state:"unavailable"});
      const actual=entries.find(r=>r.id===row.id);
      if (actual.monitorDelivery?.pair?.issuedAt > at-3000) return result({state:"too_soon"});
      const code=pair(), exp=Math.min(at+10*60*1000,state.trialDeadline);
      actual.monitorDelivery={...actual.monitorDelivery,recipient:seal(userId),
        pair:{hash:hash(code),exp,issuedAt:at}};
      save(state,entries);
      return result({state:"ready",code},true);
    }),
    usePair:(code)=>store.transact(state=>{
      const at=now();
      if (!PAIR.test(code||"") || !state.trialDeadline || state.trialDeadline<=at) return result(null);
      const entries=records(state), key=hash(code);
      const row=entries.find(r=>r.member && r.monitorDelivery?.pair?.hash===key && r.monitorDelivery.pair.exp>at);
      if (!row) return result(null);
      delete row.monitorDelivery.pair;
      save(state,entries);
      return result({id:row.id,member:row.member},true);
    }),
    grant:(subject,audience)=>store.transact(state=>{
      const nowMs=now(), entries=records(state), row=entries.find(r=>r.id===subject.id && r.member===subject.member);
      if (!row?.monitorDelivery?.recipient || !state.trialDeadline || state.trialDeadline<=nowMs) return result(null);
      const value=token(), exp=state.trialDeadline;
      row.monitorDelivery.grant={hash:hash(value),audience,exp,scope};
      save(state,entries);
      return result({value,expiresIn:Math.max(1,Math.floor((exp-nowMs)/1000))},true);
    }),
    status:(value,audience)=>store.inspect(state=>{
      const at=now(), row=access(state,value,audience,at);
      return !row ? null : {...details(state,row),expired:!state.trialDeadline || state.trialDeadline<=at};
    }),
    send:async (value,audience,text,callId)=>{
      if (typeof text!=="string" || !text.trim() || text.length>500 ||
          typeof callId!=="string" || !callId || callId.length>180) return {state:"invalid"};
      const body=text.trim();
      const reserved=await store.transact(state=>{
        const at=now(), row=access(state,value,audience,at);
        if (!row) return result({state:"unauthorized"});
        const info=details(state,row);
        if (!state.trialDeadline || at>=state.trialDeadline) return result({state:"expired",...info});
        const history = attemptsFor(state,row);
        const content=hash(body), request=hash(row.monitorDelivery.grant.hash+":"+callId+":"+content);
        const previous=history.find(a=>a.at>at-45000 && (a.request===request || a.content===content));
        if (previous) return result({state:previous.state,...info,duplicate:true});
        if (history.length>=info.limit) return result({state:"limit",...info});
        const retryKey=randomUUID();
        const recipient=unseal(row.monitorDelivery.recipient);
        if (![recipientFingerprint(recipient),hash(recipient)].includes(row.member)) throw Error("Recipient binding mismatch");
        history.push({request,content,retryKey,at,state:"unconfirmed"});
        (state.monitorAttempts ||= {})[row.member]=history;
        return result({state:"reserved",member:row.member,recipient,retryKey,...details(state,row)},true);
      });
      if (reserved.state!=="reserved") return reserved;
      let accepted=false;
      try { accepted=Boolean(await deliver(reserved.recipient,body,reserved.retryKey)); } catch {}
      if (accepted) await store.transact(state=>{
        const item=state.monitorAttempts?.[reserved.member]?.find(a=>a.retryKey===reserved.retryKey);
        if (!item) return result(false);
        item.state="accepted";
        return result(true,true);
      }).catch(()=>{});
      return {state:accepted?"accepted":"unconfirmed",deadline:reserved.deadline,remaining:reserved.remaining,limit:reserved.limit};
    },
  };
}

function connectionCommand(service,reply) {
  return async(event,verified)=>{
    if (event?.type!=="message" || event.message?.type!=="text" ||
        !/^[／/]通知接続$/u.test(String(event.message.text??"").trim())) return false;
    if (verified!==true || event.source?.type!=="user" || event.mode==="standby" ||
        !ID.test(event.source?.userId||"") || !event.replyToken) return true;
    try {
      const state=await service.issuePair(event.source.userId);
      const text={
        ready:"ChatGPTの連携画面に、下の接続コードを入力してください。招待コードとは別で、10分以内・1回限りです。\n\n"+state.code,
        not_registered:"モニターの登録が先に必要です。",
        unavailable:"試用期限が未設定か、試用が終了しています。管理者にご確認ください。",
        too_soon:"直前に発行した接続コードをご利用ください。",
      }[state.state];
      await reply(event.replyToken,[{type:"text",text:"【ChatGPT–LINE連携】\n"+text}]);
    } catch {
      await reply(event.replyToken,[{type:"text",text:"【ChatGPT–LINE連携】\n接続コードを発行できませんでした。時間をおいてお試しください。"}]).catch(()=>{});
    }
    return true;
  };
}
module.exports = {createMonitorDelivery,connectionCommand};
