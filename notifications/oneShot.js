"use strict";

const { createHash } = require("node:crypto");
const ttl = 20 * 60 * 1000;
const retain = 24 * 60 * 60 * 1000;
const freshness = 5 * 60 * 1000;
const hashPattern = /^[0-9a-f]{64}$/;
const digest = (value) => createHash("sha256").update(value).digest("hex");
function retryKey(proof) {
  const hex = digest("self-notification-v1:" + proof);
  return [hex.slice(0,8), hex.slice(8,12), "4"+hex.slice(13,16), "8"+hex.slice(17,20),hex.slice(20,32)].join("-");
}

// Product core. No dependencies on Express, LINE webhooks, dashboard, or Sheets.
function createOneShotNotifier({ recipient, deliver, messages, now = Date.now }) {
  const grants = new Map();
  function prune() {
    const at = now();
    for (const [proof, record] of grants) if (record.retainUntil <= at) grants.delete(proof);
  }
  function authorize({ proof, actor, issuedAt, purpose }) {
    prune();
    const target = recipient();
    const at = now();
    if (!target || actor !== target || !hashPattern.test(proof) || !Object.hasOwn(messages, purpose) ||
        !Number.isFinite(issuedAt) || issuedAt < at-freshness || issuedAt > at+30_000) return false;
    if (grants.has(proof)) return false;
    if (grants.size >= 128) return false;
    grants.set(proof, { target, purpose, expires: at+ttl, retainUntil: at+retain, state: "ready" });
    return true;
  }
  function locate(token, purpose) {
    const target = recipient();
    if (!target) return {state:"unavailable"};
    if (typeof token !== "string" || !hashPattern.test(token)) return {state:"invalid"};
    const proof = digest(token);
    const record = grants.get(proof);
    if (!record || record.purpose !== purpose || record.target !== target) return {state:"awaiting_approval"};
    if (record.state === "ready" && record.expires <= now()) return {state:"expired"};
    return {state:record.state, record, proof};
  }
  function status(token, purpose) { return locate(token, purpose).state; }
  async function send(token, purpose) {
    const found = locate(token, purpose);
    if (found.state !== "ready") return found.state;
    const { record, proof } = found;
    record.state = "sending";
    try {
      const accepted = await deliver({ recipient:record.target, text:messages[purpose], retryKey:retryKey(proof) });
      record.state = accepted ? "accepted" : "not_confirmed";
    } catch {
      record.state = "not_confirmed";
    }
    return record.state;
  }
  return { authorize, status, send };
}
module.exports = { createOneShotNotifier, digest };
