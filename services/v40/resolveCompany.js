"use strict";

const { findCompaniesForAi } = require("../companyService");
const { normalizeCompanyId } = require("../company/companyIdNormalizer");

const FOLLOW_UP = /^(?:じゃあ|では|あと)?(?:駐車場|パーキング|予約|空き|営業時間|定休日|料金|費用|値段|価格|納期|支払い|場所|住所|アクセス|行き方)(?:は|も)?(?:ありますか|あります|ありますでしょうか|いつですか|いつ|何時ですか|何時|どこですか|どこ|いくらですか|いくら|できますか|できます|どうですか|どう|教えてください)?$/u;

function lastV40Company(history, startedAt) {
  if (!Number.isFinite(startedAt) || !Array.isArray(history)) return "";
  // Do not skip back over an unresolved turn and revive an earlier topic.
  const latest = history.findLast((item) => item?.role === "user");
  if (!latest || !(Number(latest.timestamp) >= startedAt)) return "";
  return normalizeCompanyId(latest.companyId);
}

function isFollowUp(text) {
  return FOLLOW_UP.test(String(text || "").normalize("NFKC").replace(/[\s、。!?]/gu, ""));
}

async function resolveV40Company({ userMessage, conversationHistory, v40StartedAt }) {
  const candidates = (await findCompaniesForAi(userMessage))
    .filter((item) => normalizeCompanyId(item.company_id));
  const [first, second] = candidates;
  let resolvedCompanyId = "";
  let isConversationContinuing = false;

  if (first) {
    // A close match between two companies is a question, not a tie broken by display priority.
    if (first.strongHitCount >= 1 && (!second || first.score - second.score > 5)) {
      resolvedCompanyId = normalizeCompanyId(first.company_id);
    }
  } else if (isFollowUp(userMessage)) {
    resolvedCompanyId = lastV40Company(conversationHistory, v40StartedAt);
    isConversationContinuing = Boolean(resolvedCompanyId);
  }

  return { resolvedCompanyId, needsClarification: !resolvedCompanyId, isConversationContinuing };
}

module.exports = { resolveV40Company };
