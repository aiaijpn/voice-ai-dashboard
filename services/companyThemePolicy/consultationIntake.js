"use strict";

const { normalizeCompanyId } = require("../company/companyIdNormalizer");

const SWITCH_KIND = "consultation-intake-switch";
const TOPICS = Object.freeze({
  takamura_ai: {
    label: "高村の業務自動化相談",
    acknowledgement: "はい、その作業は業務自動化のご相談として受け付けます。手間がかかる工程や作業の頻度を、差し支えない範囲で教えてください。",
  },
  ikeda_law: {
    label: "池田法律相談",
    acknowledgement: "池田法律相談として受け付けます。どの点について相談したいか、差し支えない範囲で教えてください。",
  },
});

function isConsultationTopic(companyId) {
  return Object.hasOwn(TOPICS, companyId);
}

function classifyConsultationIntake(userMessage, forcedTheme = "") {
  const text = String(userMessage || "").normalize("NFKC").replace(/\s+/g, "");
  // 「法律相談ではなく」等を、肯定された相談目的として扱わない。
  const purpose = text.replace(
    /(?:法律相談|法務相談|契約内容の相談|(?:業務)?自動化)(?:が目的)?(?:ではなく(?:て)?|ではありません|は不要(?:です)?|は必要ありません)/g,
    ""
  );
  const bare = purpose.replace(/[?!.。、,〜～…]/g, "");
  if (/^(?:忙しいので|困っているので|ちょっと|少し)?(?:ご?相談(?:したい(?:です)?|があります|がある|です|できますか|いいですか|させてください|お願いします|してください)?|ご?相談しても(?:いい|よい)ですか)$/.test(bare)) {
    return { action: "clarify" };
  }

  // 道具や資料の名前ではなく、業務で何を変えたいかを先に見る。
  const explicitAutomation =
    /(?:業務|作業|転記|入力)(?:の|を)?(?:自動化|効率化)|(?:入力|転記|打ち直し|手作業|作業)(?:を|の手間を)(?:もっと)?(?:減ら|なく|短縮)|(?:自動化|業務効率化|業務改善)(?:の?相談|したい|できますか|できないか|をお願い)/.test(purpose);
  const manualOfficeWork =
    /見積[書り]?|請求書|注文|週報|excel|エクセル|スプレッドシート/i.test(purpose) &&
    /転記|打ち直|入力し直|手入力|手作業で入力|コピペ|コピーして/.test(purpose);

  // 「法律相談の受付を自動化」は、法律の助言を求める発言ではない。
  const legalText = purpose.replace(/(?:法律相談|法務相談)の(?:受付|予約|記録|入力|事務)/g, "");
  const legalRequest = [
    /池田法律相談|(?:法律|法務|離婚)の?相談|(?:弁護士|法律事務所)に[^。!?]{0,18}(?:相談|聞き|依頼|確認)|法的(?:に|な)[^。!?]{0,16}(?:相談|対応|手続|問題)/,
    /契約(?:書)?(?:の)?(?:内容|条項|条件)[^。!?]{0,16}(?:見て|確認|チェック|相談|レビュー)|契約[^。!?]{0,18}(?:解約|解除|違約金)/,
    /(?:代金|報酬|養育費|残業代|給料|請求額)(?:が|を)?(?:未払い|払って(?:くれない|くれません|もらえない|もらえません)|支払われ(?:ない|ません|ず)|入金され(?:ない|ません|ず))|未払い[^。!?]{0,12}(?:どうしたら|どうすれば|回収|請求したい|相談)/,
    /(?:突然クビ|不当解雇|連帯保証人)[^!?]{0,24}(?:どうしたら|どうすれば|断れ|相談|違法|できますか)/,
  ].some((pattern) => pattern.test(legalText));
  const additionallyRequestsLegalHelp =
    /契約(?:書)?(?:の)?(?:内容|条項|条件)も(?:見て|確認|チェック|相談|レビュー)|未払い[^。!?]{0,8}も相談/.test(legalText);

  if (legalRequest && (explicitAutomation || (manualOfficeWork && additionallyRequestsLegalHelp))) {
    return { action: "clarify-mixed" };
  }

  const companyId = legalRequest
    ? "ikeda_law"
    : (explicitAutomation || manualOfficeWork) ? "takamura_ai" : "";
  if (!companyId) return null;

  const fixed = normalizeCompanyId(forcedTheme);
  return { action: fixed && fixed !== companyId ? "confirm-switch" : "accept", companyId };
}

function buildConsultationIntakeReply({ action, companyId }) {
  if (action === "accept") {
    const topic = TOPICS[companyId];
    return {
      companyId,
      matchedCompanyId: companyId,
      currentCompanyId: companyId,
      topicLabel: `【${topic.label}】`,
      replyText: `${topic.acknowledgement}\n【${topic.label}】`,
    };
  }

  let replyText = "どのような内容のご相談でしょうか？ お困りごとを一言で教えてください。";
  if (action === "clarify-mixed") {
    replyText = "作業の自動化と法律のご相談のうち、どちらから始めますか？";
  } else if (action === "confirm-switch") {
    replyText = `${TOPICS[companyId].label}に切り替えて、このご相談を受け付けますか？「はい」か「いいえ」でお答えください。`;
  }
  return { topicLabel: "【テーマ無し】", replyText };
}

module.exports = {
  SWITCH_KIND,
  isConsultationTopic,
  classifyConsultationIntake,
  buildConsultationIntakeReply,
};
