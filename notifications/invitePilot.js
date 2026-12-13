"use strict";
const { createHash, randomBytes, timingSafeEqual } = require("node:crypto");
const ID = /^U[0-9a-f]{32}$/i;
const KEY = /^[0-9a-f]{32}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const SLOT = /^[0-9a-f]{16}$/;
const LIMIT = 5;
const INVITE_TTL = 72 * 60 * 60 * 1000;
const TRIAL_LIMIT = 20;
const validTrialLimit = value => Number.isSafeInteger(value) && value >= 1;
const effectiveTrialLimit = state => validTrialLimit(state.trialNotificationLimit) ? state.trialNotificationLimit : TRIAL_LIMIT;
const JST_OFFSET = 9 * 60 * 60 * 1000;
const dateTimePrefix = /^[2-9][0-9]{3}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}$/;
const deadlineValue = (value) => Number.isSafeInteger(value) && value > 0 && value <= Date.UTC(9999,11,31,14,59);
function deadlineInput(ms) {
  return deadlineValue(ms) ? new Date(ms+JST_OFFSET).toISOString().slice(0,16) : "";
}
function parseDeadline(input) {
  if (typeof input !== "string" || !dateTimePrefix.test(input)) return null;
  const ms = Date.parse(input+":00+09:00");
  return deadlineValue(ms) && deadlineInput(ms) === input ? ms : null;
}
const deadlineFormat = new Intl.DateTimeFormat("ja-JP",{
  timeZone:"Asia/Tokyo",year:"numeric",month:"long",day:"numeric",hour:"2-digit",minute:"2-digit",hourCycle:"h23",
});
const formatDeadline = ms => deadlineFormat.format(ms)+"（日本時間）";
const SEND_WINDOW = 30 * 1000;
const DELIVERY_STATES = ["sending","accepted","uncertain"];
const digest = (s) => createHash("sha256").update(s).digest("hex");
const empty = () => ({ invites:[] });
const recipientFingerprint = (id) => digest(id.toLowerCase());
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
  if (!s || typeof s !== "object" || (Object.hasOwn(s,"trialDeadline") && !deadlineValue(s.trialDeadline))) return false;
  if (Object.hasOwn(s,"trialNotificationLimit") && !validTrialLimit(s.trialNotificationLimit)) return false;
  if (!Object.hasOwn(s,"invites")) return Boolean(legacy(s));
  if (!Array.isArray(s.invites) || s.invites.length > LIMIT) return false;
  const ids = new Set(), hashes = new Set(), members = new Set();
  return s.invites.every(r=>{
    if (!r || typeof r.id !== "string" || !SLOT.test(r.id) || ids.has(r.id) ||
        (r.member !== null && (!isDigest(r.member) || members.has(r.member))) ||
        (r.hash === null ? !(r.member && r.until === null) :
          !isDigest(r.hash) || hashes.has(r.hash) || !Number.isSafeInteger(r.until))) return false;
    if (Object.hasOwn(r,"target") && (!isDigest(r.target) || !r.hash ||
        !DELIVERY_STATES.includes(r.delivery) || !Number.isSafeInteger(r.sendStartedAt) ||
        (r.member !== null && r.member !== r.target))) return false;
    if (!Object.hasOwn(r,"target") && (Object.hasOwn(r,"delivery") || Object.hasOwn(r,"sendStartedAt"))) return false;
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
  function redeem(state,id,key,bare) {
    const ok = value => ({value,changed:false});
    if (typeof id !== "string" || !ID.test(id) || typeof key !== "string" || !KEY.test(key)) return ok("invalid");
    const member = recipientFingerprint(id), previous = digest(id), hash = Buffer.from(digest(key),"hex");
    const at = now(), all = rows(state), entries = active(state,at);
    const matches = r=>r.hash && timingSafeEqual(Buffer.from(r.hash,"hex"),hash);
    if (bare) {
      const row = all.find(matches);
      if (!row) return ok("unknown");
      // Only invitations delivered to a named LINE recipient support code-only replies.
      if (!row.target) return ok("prefix_required");
      if (row.target !== member || (!row.member && row.until <= at)) return ok("invalid");
    }
    // An already enrolled account must not consume a second invite.
    if (entries.some(r=>r.member === member || r.member === previous)) return ok("registered");
    const index = entries.findIndex(r=>!r.member && (!r.target || r.target === member) && matches(r));
    if (index < 0) return ok("invalid");
    entries[index] = {...entries[index],member};
    save(state,entries);
    return {value:"registered",changed:true};
  }
  const trialAt = (state,at)=>({
    deadline:state.trialDeadline || null,
    expired:Boolean(state.trialDeadline && state.trialDeadline <= at),
    limit:effectiveTrialLimit(state),
  });
  return {
    trialStatus:()=>store.inspect(state=>trialAt(state,now())),
    changeDeadline:(input)=>store.transact(state=>{
      const deadline = parseDeadline(input);
      if (deadline === null || deadline <= now()) return {value:false,changed:false};
      const changed = state.trialDeadline !== deadline;
      state.trialDeadline = deadline;
      return {value:true,changed};
    }),
    changeNotificationLimit:(input)=>store.transact(state=>{
      const value = typeof input === 'string' && /^\d+$/.test(input) ? Number(input) : NaN;
      if (!validTrialLimit(value)) return {value:false,changed:false};
      const changed = state.trialNotificationLimit !== value;
      state.trialNotificationLimit = value;
      return {value:true,changed};
    }),
    status:()=>store.inspect(state=>{
      const at = now();
      const entries = active(state,at).map(r=>({id:r.id,state:r.member?"enrolled":"pending",
        until:r.member?null:r.until, target:r.target,
        delivery:r.delivery === "sending" && at >= r.sendStartedAt + SEND_WINDOW ? "uncertain" : r.delivery}));
      return {entries,limit:LIMIT,available:LIMIT-entries.length,trial:trialAt(state,at)};
    }),
    issue:(recipient)=>store.transact(state=>{
      const at = now(), entries = active(state,at);
      if (recipient !== undefined && (typeof recipient !== "string" || !ID.test(recipient))) {
        return {value:{state:"invalid"},changed:false};
      }
      const target = recipient === undefined ? null : recipientFingerprint(recipient);
      if (target && entries.some(r=>r.target === target || r.member === target || r.member === digest(recipient))) {
        return {value:{state:"already"},changed:false};
      }
      if (entries.length >= LIMIT) return {value:{state:"full"},changed:false};
      const key = generate(), hash = digest(key), id = part(hash), until = at+INVITE_TTL;
      if (!KEY.test(key) || rows(state).some(r=>r.id===id || r.hash===hash)) throw Error("Could not generate invite");
      const row = {id,hash,until,member:null};
      if (target) Object.assign(row,{target,delivery:"sending",sendStartedAt:at});
      save(state,[...entries,row]);
      return {value:{state:"issued",key,id,until},changed:true};
    }),
    finishDelivery:(id,accepted)=>store.transact(state=>{
      const entries = rows(state);
      const row = entries.find(r=>r.id === id && r.delivery === "sending");
      if (!row) return {value:false,changed:false};
      row.delivery = accepted === true ? "accepted" : "uncertain";
      save(state,entries);
      return {value:true,changed:true};
    }),
    clear:(id)=>store.transact(state=>{
      if (typeof id !== "string" || !SLOT.test(id)) return {value:false,changed:false};
      const existing = rows(state);
      if (existing.some(r=>r.id === id && r.delivery === "sending" && now() < r.sendStartedAt+SEND_WINDOW)) {
        return {value:false,changed:false};
      }
      const entries = existing.filter(r=>r.id !== id);
      if (entries.length === existing.length) return {value:false,changed:false};
      save(state,entries);
      return {value:true,changed:true};
    }),
    eligible:(id)=>store.inspect(state=>ID.test(id || "") && rows(state).some(r=>r.member === digest(id) || r.member === recipientFingerprint(id))),
    claim:async (id,key)=>(await store.transact(state=>redeem(state,id,key,false)))==="registered",
    claimBare:(id,key)=>store.transact(state=>redeem(state,id,key,true)),
  };
}
function commandHandler({pilot,reply}) {
  return async (event,verified) => {
    if (event?.type !== "message" || event.message?.type !== "text") return false;
    const text = String(event.message.text ?? "").trim();
    const claimCommand = /^[／/]通知招待(?:\s|$)/u.test(text);
    const linkCommand = /^[／/]通知連携$/u.test(text);
    const bareCode = KEY.test(text);
    if (!linkCommand && !claimCommand && !bareCode) return false;
    // Do not pass invitation credentials from unverified or non-direct events to conversation processing.
    if (verified !== true || event.source?.type !== "user" || event.mode === "standby" ||
        !ID.test(event.source?.userId || "") || !event.replyToken) return true;
    try {
      const id = event.source.userId;
      const key = claimCommand && text.match(/^[／/]通知招待[ \t　]+([0-9a-f]{32})$/u)?.[1];
      const status = bareCode ? await pilot.claimBare(id,text) :
        key ? (await pilot.claim(id,key) ? "registered" : "invalid") :
        await pilot.eligible(id) ? "registered" : claimCommand ? "invalid" : "invitation_only";
      if (status === "unknown") return false;
      const heading = "【ChatGPT–LINE連携】";
      let registered;
      if (status === "registered") {
        const trial = await pilot.trialStatus();
        const expiry = trial.deadline
          ? (trial.expired ? "試用の利用期限は終了しました。\n設定されていた利用期限：" : "試用の利用期限：")+formatDeadline(trial.deadline)
          : "試用の利用期限：未設定";
        registered = "モニター登録済みです。\n"+expiry+"\n通知は試用期間中に合計"+trial.limit+"通までです。\n"+(trial.deadline && !trial.expired
          ? "対応するChatGPTで連携を開き、このトークに「/通知接続」と送ってください。"
          : "現在は利用できません。試用の利用期限は管理者にご確認ください。");
      }
      const body = {
        registered,
        invalid:"この招待は利用できません。招待の有効期限と、招待が届いたLINEアカウントをご確認ください。",
        prefix_required:"手動発行の招待は、案内された「/通知招待」から始まる1行をそのまま送ってください。",
        invitation_only:"モニターは招待制です。招待を受けた方は、案内された招待コードをこのトークに送り返してください。",
      }[status];
      const message = heading+"\n"+body;
      await reply(event.replyToken,[{type:"text",text:message}]);
    } catch {
      // Never let an upstream error expose an invitation key in a webhook log.
      await reply(event.replyToken,[{type:"text",text:"【ChatGPT–LINE連携】\nいまは登録状況を確認できません。時間をおいてお試しください。"}]).catch(()=>{});
    }
    return true;
  };
}
module.exports = {effectiveTrialLimit,  empty, valid, createPilot, commandHandler, recipientFingerprint, deadlineInput, formatDeadline, parseDeadline };
