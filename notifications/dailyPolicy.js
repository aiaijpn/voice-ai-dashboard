"use strict";
const { createHash } = require("node:crypto");
const day = 86_400_000;
const jst = 9 * 3_600_000;
const freshness = 5 * 60_000;
const retained = 3 * day;
const defaultPolicy = Object.freeze({ cutoff:"02:00", dailyLimit:20 });
const hashPattern = /^[0-9a-f]{64}$/;
const requestPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const digest = (value) => createHash("sha256").update(value).digest("hex");
const validPolicy = (cfg) => !!cfg && typeof cfg.cutoff === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(cfg.cutoff) &&
  Number.isSafeInteger(cfg.dailyLimit) && cfg.dailyLimit >= 0;
function localCutoff(at, cutoff, offset = 0) {
  const date = new Date(at + jst);
  const [hh,mm] = cutoff.split(":").map(Number);
  return Date.UTC(date.getUTCFullYear(),date.getUTCMonth(),date.getUTCDate()+offset,hh,mm)-jst;
}
function periodStart(at, cutoff) {
  const today = localCutoff(at,cutoff);
  return at < today ? today - day : today;
}
function emptyState() { return { policy:{...defaultPolicy}, grants:{}, attempts:{} }; }
function retryKey(proof, id) {
  const hex = digest("self-notification:" + proof + ":" + id);
  return [hex.slice(0,8),hex.slice(8,12),"4"+hex.slice(13,16),"8"+hex.slice(17,20),hex.slice(20,32)].join("-");
}

// Product core. Storage and delivery are adapters. The storage adapter serializes writes.
function createDailyNotifier({ store, recipient, deliver, messages, now = Date.now, defaultToUnlimited = false }) {
  function expire(state, at) {
    for (const [k,v] of Object.entries(state.grants)) if (v.expires <= at-retained) delete state.grants[k];
    for (const [k,v] of Object.entries(state.attempts)) if (v.at <= at-retained) delete state.attempts[k];
  }
  function details(state, at) {
    const start = periodStart(at,state.policy.cutoff);
    const used = Object.values(state.attempts).filter((attempt)=>attempt.at >= start && attempt.at < start + day).length;
    // Only the dedicated operator instance opts in to waiving the legacy limit.
    // A setting saved explicitly with this version still takes precedence.
    const dailyLimit = defaultToUnlimited && state.policy.explicitDailyLimit !== true ? 0 : state.policy.dailyLimit;
    return { cutoff:state.policy.cutoff, dailyLimit, used, resetAt:start + day };
  }
  const policy = () => store.inspect((state) => details(state,now()));
  const changePolicy = (updated) => {
    if (!validPolicy(updated)) throw Error("Invalid notification policy");
    return store.transact((state) => {
      state.policy = { cutoff:updated.cutoff, dailyLimit:updated.dailyLimit, explicitDailyLimit:true };
      return { changed:true };
    });
  };
  async function authorize({proof,actor,issuedAt,purpose}) {
    const target = recipient();
    const at = now();
    if (!target || actor !== target || typeof proof !== "string" || !hashPattern.test(proof) ||
        !Object.hasOwn(messages,purpose) || !Number.isFinite(issuedAt) || issuedAt < at-freshness || issuedAt > at+30_000) return false;
    return store.transact((state)=>{
      if (Object.hasOwn(state.grants,proof)) return { value:false };
      expire(state,at);
      state.grants[proof] = { target:digest(target), purpose, expires:localCutoff(issuedAt,state.policy.cutoff,1) };
      return { changed:true,value:true };
    });
  }
  function authenticate(token,purpose) {
    const target = recipient();
    if (!target) return {state:"unavailable"};
    if (typeof token !== "string" || !hashPattern.test(token)) return {state:"invalid"};
    if (!Object.hasOwn(messages,purpose)) return {state:"invalid"};
    return { target, proof:digest(token), purpose };
  }
  function locate(state, identity, id) {
    const at = now();
    const grant = state.grants[identity.proof];
    if (!grant || grant.purpose !== identity.purpose || grant.target !== digest(identity.target)) return {state:"awaiting_approval"};
    const key = id ? digest(identity.proof + ":" + id) : null;
    const attempt = key && state.attempts[key];
    if (attempt) return {state:attempt.state};
    if (grant.expires <= at) return {state:"expired"};
    const current = details(state,at);
    if (current.dailyLimit > 0 && current.used >= current.dailyLimit) return {state:"daily_limit", resetAt:current.resetAt};
    return {state:"ready", expiresAt:grant.expires, remaining:current.dailyLimit === 0 ? null : current.dailyLimit-current.used, key, at};
  }
  function validateId(id) {
    if (id === undefined) return undefined;
    return typeof id === "string" && requestPattern.test(id) ? id.toLowerCase() : null;
  }
  async function status(token,purpose,id) {
    const identity = authenticate(token,purpose);
    if (identity.state) return identity;
    id = validateId(id);
    if (id === null) return {state:"invalid_request"};
    return store.inspect((state)=>locate(state,identity,id));
  }
  async function send(token,purpose,id) {
    const identity = authenticate(token,purpose);
    if (identity.state) return identity;
    id = validateId(id);
    if (id === null) return {state:"invalid_request"};
    // Legacy clients without a unique key retain their one-shot behavior for their grant.
    id = id || "default";
    const preflight = await store.inspect((state)=>locate(state,identity,id));
    if (preflight.state !== "ready") return preflight;
    const assigned = await store.transact((state)=>{
      const result = locate(state,identity,id);
      if (result.state !== "ready") return {value:result};
      expire(state,result.at);
      state.attempts[result.key] = { at:result.at,state:"sending" };
      return {changed:true,value:result};
    });
    if (assigned.state !== "ready") return assigned;
    let sent = false;
    try {
      sent = Boolean(await deliver({ recipient:identity.target,text:messages[purpose],retryKey:retryKey(identity.proof,id) }));
    } catch {}
    const result = { state:sent ? "accepted" : "not_confirmed" };
    await store.transact((state)=>{
      if (!Object.hasOwn(state.attempts,assigned.key)) throw Error("Missing notification reservation");
      state.attempts[assigned.key].state = result.state;
      return {changed:true};
    });
    return result;
  }
  return {authorize,status,send,policy,changePolicy};
}
module.exports = { createDailyNotifier, defaultPolicy, validPolicy, emptyState, digest, localCutoff, periodStart };
