"use strict";
const { createHash, randomBytes, timingSafeEqual } = require("node:crypto");
const ID = /^U[0-9a-f]{32}$/i;
const KEY = /^[0-9a-f]{32}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const TTL = 24 * 60 * 60 * 1000;
const digest = (s) => createHash("sha256").update(s).digest("hex");
const empty = () => ({ pending:null, member:null });
function valid(state) {
  return Boolean(state && (state.member === null ||
    (typeof state.member === "string" && DIGEST.test(state.member))) &&
    (state.pending === null || (state.member === null && state.pending &&
      typeof state.pending.hash === "string" && DIGEST.test(state.pending.hash) &&
      Number.isSafeInteger(state.pending.until))));
}
function createPilot({store, now = Date.now, generate = () => randomBytes(16).toString("hex")}) {
  const stateAt = (state) => state.member ? "enrolled" :
    state.pending?.until > now() ? "pending" : "empty";
  return {
    status:()=>store.inspect(state=>({state:stateAt(state), until:state.pending?.until})),
    issue:()=>store.transact(state=>{
      const current = stateAt(state);
      if (current !== "empty") return {value:{state:current},changed:false};
      const key = generate();
      state.pending = {hash:digest(key), until:now()+TTL};
      return {value:{state:"issued",key,until:state.pending.until},changed:true};
    }),
    clear:()=>store.transact(state=>{
      const changed = Boolean(state.pending || state.member);
      Object.assign(state,empty());
      return {value:changed,changed};
    }),
    eligible:(id)=>store.inspect(state=>ID.test(id || "") && state.member === digest(id)),
    claim:(id,key)=>store.transact(state=>{
      if (!ID.test(id || "") || !KEY.test(key || "")) return {value:false,changed:false};
      if (state.member === digest(id)) return {value:true,changed:false};
      if (stateAt(state)!=="pending" || !timingSafeEqual(
        Buffer.from(state.pending.hash,"hex"),Buffer.from(digest(key),"hex"))) {
        return {value:false,changed:false};
      }
      state.member = digest(id);
      state.pending = null;
      return {value:true,changed:true};
    }),
  };
}
function commandHandler({pilot,reply}) {
  return async (event,verified) => {
    if (event?.type !== "message" || event.message?.type !== "text") return false;
    const text = String(event.message.text ?? "").trim();
    const claimCommand = /^[／/]通知招待(?:\s|$)/u.test(text);
    const linkCommand = /^[／/]通知連携$/u.test(text);
    if (!linkCommand && !claimCommand) return false;
    // Do not pass invitation credentials to the conversation pipeline.
    if (verified !== true || event.source?.type !== "user" || event.mode === "standby" ||
        !ID.test(event.source?.userId || "") || !event.replyToken) return true;
    try {
      const id = event.source.userId;
      const key = claimCommand && text.match(/^[／/]通知招待[ \t　]+([0-9a-f]{32})$/u)?.[1];
      const enrolled = key ? await pilot.claim(id,key) : await pilot.eligible(id);
      const message = enrolled
        ? "モニター登録済みです。ChatGPTとの連携はまだ利用できません。準備ができるまでお待ちください。"
        : claimCommand
          ? "この招待は利用できません。ご案内元にご確認ください。"
          : "通知連携は招待制です。招待を受けた方は、案内された招待コマンドを送ってください。";
      await reply(event.replyToken,[{type:"text",text:message}]);
    } catch {
      // Never let an upstream error expose an invitation key in a webhook log.
      await reply(event.replyToken,[{type:"text",text:"いまは通知連携の状態を確認できません。時間をおいてお試しください。"}]).catch(()=>{});
    }
    return true;
  };
}
module.exports = { empty, valid, createPilot, commandHandler };
