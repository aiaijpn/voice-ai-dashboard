"use strict";

const { normalizeCompanyId } = require("../company/companyIdNormalizer");

const AUTOMATION_COMPANY_ID = "takamura_ai";
const AUTOMATION_LABEL = "高村の業務自動化相談";
const SWITCH_KIND = "automation-intake-switch";

function classifyConsultationIntake(userMessage, forcedTheme = "") {
  const text = String(userMessage || "").normalize("NFKC").replace(/\s+/g, "");
  const bare = text.replace(/[?!.。、,〜～…]/g, "");
  if (/^(?:ご?相談(?:したい(?:です)?|があります|がある|です|できますか|いいですか|させてください|お願いします|してください)?|ご?相談しても(?:いい|よい)ですか)$/.test(bare)) {
    return "clarify";
  }

  const explicitAutomation = /業務(?:の)?(?:自動化|効率化)|(?:作業|入力|転記)の?自動化/.test(text);
  const manualOfficeWork =
    /見積[書り]?|請求書|注文|週報|excel|エクセル|スプレッドシート/i.test(text) &&
    /転記|打ち直|入力し直|手入力|手作業で入力|コピペ|コピーして/.test(text);

  if (!explicitAutomation && !manualOfficeWork) return "";
  // A message with both office-automation and legal signals needs clarification.
  if (/池田法律|法律|弁護士|法務|法的|離婚|訴訟/.test(text)) return "clarify";

  const fixed = normalizeCompanyId(forcedTheme);
  return fixed && fixed !== AUTOMATION_COMPANY_ID ? "confirm-switch" : "accept";
}

function buildConsultationIntakeReply(action) {
  if (action === "accept") {
    return {
      companyId: AUTOMATION_COMPANY_ID,
      matchedCompanyId: AUTOMATION_COMPANY_ID,
      currentCompanyId: AUTOMATION_COMPANY_ID,
      topicLabel: `【${AUTOMATION_LABEL}】`,
      replyText: "はい、そういった作業もご相談いただけます。\n差し支えない範囲で、手間がかかる工程や作業の頻度を教えてください。"
        + `\n【${AUTOMATION_LABEL}】`,
    };
  }
  return {
    topicLabel: "【テーマ無し】",
    replyText: action === "confirm-switch"
      ? `${AUTOMATION_LABEL}に切り替えて、このご相談を受け付けますか？「はい」か「いいえ」でお答えください。`
      : "どのような内容のご相談でしょうか？ お困りごとを一言で教えてください。",
  };
}

module.exports = {
  AUTOMATION_COMPANY_ID,
  SWITCH_KIND,
  classifyConsultationIntake,
  buildConsultationIntakeReply,
};
