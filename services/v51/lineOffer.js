"use strict";

const TTL_MS = 30 * 60 * 1000;
const PREFIX = "v51_handoff:";
const QUESTION = "この相談の要点を、栄一さんにLINEで送りますか？";

function cleanSummary(value) {
  if (typeof value !== "string") return "";
  const text = value.trim().replace(/\s+/gu, " ");
  if (!text || text.length > 240 || /https?:|www\.|[\p{Cc}\p{Cf}]/iu.test(text)) return "";
  return text;
}

function parseChoice(data) {
  const match = /^v51_handoff:(yes|no):([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/u.exec(String(data || ""));
  return match ? { choice: match[1], offerId: match[2] } : null;
}

function offerMessage({ id, summary }) {
  return {
    type: "text",
    text: `${QUESTION}\n\n送る内容\n${summary}`,
    quickReply: {
      items: [["yes", "送る"], ["no", "今は送らない"]].map(([choice, label]) => ({
        type: "action",
        action: { type: "postback", label, data: `${PREFIX}${choice}:${id}` },
      })),
    },
  };
}

module.exports = { TTL_MS, PREFIX, cleanSummary, parseChoice, offerMessage };
