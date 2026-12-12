"use strict";
const { createHash, randomBytes, timingSafeEqual } = require("node:crypto");
const ID = /^U[0-9a-f]{32}$/i;
const KEY = /^[0-9a-f]{32}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const SLOT = /^[0-9a-f]{16}$/;
const LIMIT = 5;
const TTL = 72 * 60 * 60 * 1000;
const digest = (s) => createHash("sha256").update(s).digest("hex");
const empty = () => ({ invites:[] });
const part = (s) => digest("invite-slot:"+s).slice(0,16);
const isDigest = (x) => typeof x === "string" && DIGEST.test(x);
const legacy = (s) => !Object.hasOwn(s,"invites") && (s.member === null || isDigest(s.member)) &&
  (s.pending === null || (s.member === null && s.pending && isDigest(s.pending.hash) &&
    Number.isSafeInteger(s.pending.until)));
const rows = (s) => {
  if (Array.isArray(s.invites)) return s.invites;
  if (s.member) return [{id:part(s.member), hash:null, until:null, member:s.member}];
  if (s.pending) return [{id:part(s.pending.hash), hash:s.pending.hash, until:s.pending.until, member:null}];
  return [];
};
function valid(s) {
  if (!s || typeof s !== "object") return false;
  if (!Object.hasOwn(s,"invites")) return Boolean(legacy(s));
  if (!Array.isArray(s.invites) || s.invites.length > LIMIT) return false;
  const ids = new Set(), hashes = new Set(), members = new Set();
  return s.invites.every(r=>{
    if (!r || typeof r.id !== "string" || !SLOT.test(r.id) || ids.has(r.id) ||
        (r.member !== null && (!isDigest(r.member) || members.has(r.member))) ||
        (r.hash === null ? !(r.member && r.until === null) :
          !isDigest(r.hash) || hashes.has(r.hash) || !Number.isSafeInteger(r.until))) return false;
    ids.add(r.id);
    if (r.hash) hashes.add(r.hash);
    if (r.member) members.add(r.member);
    return true;
  });
}
const save = (s,invites) => {
  s.invites = invites;
  delete s.pending;
  delete s.member;
};
function createPilot({store, now = Date.now, generate = () => randomBytes(16).toString("hex")}) {
  const active = (state, at) => rows(state).filter(r=>r.member || r.until > at);
  return {
    status:()=>store.inspect(state=>{
      const entries = active(state,now()).map(r=>({id:r.id,state:r.member?"enrolled":"pending",until:r.member?null:r.until}));
      return {entries,limit:LIMIT,available:LIMIT-entries.length};
    }),
    issue:()=>store.transact(state=>{
      const at = now(), entries = active(state,at);
      if (entries.length >= LIMIT) return {value:{state:"full"},changed:false};
      const key = generate(), hash = digest(key), id = part(hash), until = at+TTL;
      if (!KEY.test(key) || rows(state).some(r=>r.id===id || r.hash===hash)) throw Error("Could not generate invite");
      save(state,[...entries,{id,hash,until,member:null}]);
      return {value:{state:"issued",key,id,until},changed:true};
    }),
    clear:(id)=>store.transact(state=>{
      if (typeof id !== "string" || !SLOT.test(id)) return {value:false,changed:false};
      const existing = rows(state), entries = existing.filter(r=>r.id !== id);
      if (entries.length === existing.length) return {value:false,changed:false};
      save(state,entries);
      return {value:true,changed:true};
    }),
    eligible:(id)=>store.inspect(state=>ID.test(id || "") && rows(state).some(r=>r.member === digest(id))),
    claim:(id,key)=>store.transact(state=>{
      if (!ID.test(id || "") || !KEY.test(key || "")) return {value:false,changed:false};
      const member = digest(id), hash = Buffer.from(digest(key),"hex"), at = now();
      const entries = active(state,at);
      // An already enrolled account must not consume a second invite.
      if (entries.some(r=>r.member === member)) return {value:true,changed:false};
      const index = entries.findIndex(r=>!r.member && r.hash &&
        timingSafeEqual(Buffer.from(r.hash,"hex"),hash));
      if (index < 0) return {value:false,changed:false};
      entries[index] = {...entries[index],member};
      save(state,entries);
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
