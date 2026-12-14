"use strict";

const OFFER_MEMO = "v50-handoff-offer";
const OFFER_SUFFIX = "この内容を栄一に引き継ぐ場合は「引き継いで」と送ってください。";

function isHandoffConsent(text) {
  return /^(?:栄一(?:さん)?に)?引き継いで(?:ください|お願いします)?$/u
    .test(String(text || "").normalize("NFKC").replace(/[\s。！!、]/gu, ""));
}

function hasFreshOffer(history, now = Date.now()) {
  const last = Array.isArray(history) ? history.at(-1) : null;
  const timestamp = Number(last?.timestamp);
  return last?.sourceType === "ai_reply" && last.operatorMemo === OFFER_MEMO &&
    timestamp <= now && now - timestamp <= 30 * 60 * 1000;
}

module.exports = { OFFER_MEMO, OFFER_SUFFIX, isHandoffConsent, hasFreshOffer };
