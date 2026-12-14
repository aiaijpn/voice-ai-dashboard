"use strict";

const { BASE_URL, MENU, DETAILS, WORK_AI_CONSULT } = require("./content");
const { normalizeCommonQuestion: key } = require("../commonFaq");

const MEMO_PREFIX = "v40-rich-menu:";
const MAX_CONTEXT_AGE_MS = 30 * 60 * 1000;
const WORK_AI_TOPIC = "workAiConsult";
const TOPICS = new Set([...Object.keys(MENU), WORK_AI_TOPIC]);
// Match whole turns so negations and explicit changes of subject are not claimed.
const WORK_AI_START = [
  /^(?:仕事|業務)(?:での|の)?ai活用(?:について|に関して|の)?(?:ご?相談(?:したい|させてください|がある|があります)|教えてほしい)(?:です|んです|のですが)?$/u,
  /^(?:(?:仕事|業務)(?:で|に)aiを|aiを(?:仕事|業務)(?:で|に))(?:(?:使い|(?:いか|活|生)かし|取り入れ|導入し)たい|(?:使い|(?:いか|活|生)かし|取り入れ)たくてご?相談したい)(?:です|んです|のですが)?$/u,
];
const WORK_AI_SERVICES = [
  /^(?:どんな|どういう)ことが(?:できる|出来る)(?:の|んですか|のですか|ですか)?(?:(?:あるいは|または)?サービス(?:が|は)?(?:ある|ありますか)(?:の)?)?$/u,
  /^(?:どんな|どういう)サービス(?:が|は|を)?(?:ある|ありますか|提供していますか|頼めますか)(?:の|んですか)?$/u,
  /^(?:(?:サービス内容|サービスの内容|サービスの種類|サービスの一覧|できること|頼めること)(?:は|を教えて(?:ください)?)?|(?:何|なに)を(?:お願い|依頼)(?:できる|できますか)(?:の)?)$/u,
];
const WORK_AI_EFFICIENCY = /^(?:(?:テーマ|目的|やりたいこと)(?:は|が))?(?:(?:仕事|業務|作業)の?)?効率化(?:です|でお願いします|を?したい(?:です)?|について(?:相談したい(?:です)?)?)?$/u;
const FOLLOW_UP_PREFIX = /^(?:じゃあ|それなら|それでは|では|なら|あと)/u;

const DIRECT = [
  ["cases", /(?:栄一|高村)(?:さん)?の(?:過去の|これまでの)?(?:実績|事例|導入例)/u],
  ["about", /コアファイン.{0,8}(?:どんな会社|何の会社|何をする会社|どんなこと|どんな仕事)/u],
  ["about", /(?:栄一|たかむらえいいち|高村)(?:は|って|さんって|さんは|さん|について|の)?(?:そもそも|普段|具体的に)?(?:何者|どんな人|だれ|誰|とは|プロフィール|自己紹介|紹介|何をして|なにをして|何して|なにして|何やって|なにやって|どんな仕事|何の仕事|何の人|詳しく|教えて|知らない)/u],
  ["about", /^(?:栄一(?:について)?|高村栄一|自己紹介して|運営者は誰|運営者を教えて|誰が運営して|どなたが運営)/u],
  ["trialManual", /(?:お試し|おためし|(?:3000|5000|[35]千|[三五]千)円)(?:の)?(?:1(?:番|つ目)|手作業)|^(?:1番手作業|手作業のお試し)/u],
  ["trialFee", /(?:お試し|おためし|(?:3000|5000|[35]千|[三五]千)円)(?:の)?(?:2(?:番|つ目)|ai料金)|^ai料金のお試し/u],
  ["trialSkill", /(?:お試し|おためし|(?:3000|5000|[35]千|[三五]千)円)(?:の)?(?:3(?:番|つ目)|自分の仕事|aiの使い方)|^aiの使い方のお試し/u],
  ["trialAvailability", /(?:お試し|おためし|募集枠).{0,12}(?:空き|まだやって|今もやって|空いて|受け付けて)|(?:今|まだ).{0,5}(?:お試し|おためし).{0,7}(?:できる|できます|受け|やって)/u],
  ["trialScope", /(?:(?:3000|5000|[35]千|[三五]千)円|お試し|おためし).{0,13}(?:どこまで|範囲|追加料金|本格導入|継続|別料金)/u],
  ["trial", /(?:お試し|おためし|おためしサービス|(?:3000|5000|[35]千|[三五]千)円)(?:で|って|の|は|サービス|体験|コース|メニュー|に|を|できる|って何|何|何円|いくら|だけ|なら|プラン|試せる|見直し|税込)|^(?:お試し|おためし|(?:3000|5000|[35]千|[三五]千)円)(?:税込)?$/u],
  ["casesReception", /(?:line|問い合わせ|問合せ).{0,10}(?:受付|応答|返信).{0,14}(?:事例|実例|例は|実績)|(?:導入事例|実装例).{0,8}(?:line|問い合わせ)/u],
  ["casesCalendar", /(?:予定と実績|活動カレンダー|活動管理|カレンダー).{0,12}(?:事例|見分け|工夫|実績|例|で管理)/u],
  ["casesWeekly", /(?:週報|報告書).{0,8}(?:サンプル|見本|実績|事例|活用例)|(?:事例|見本).{0,8}週報/u],
  ["cases", /(?:ai活用|業務改善|導入|自動化|実装|支援)(?:の)?(?:事例|実例|実績)|^(?:どんな|どういう)?(?:事例|実績|実例)(?:を|は|が|って|ある|どんな|教えて|見たい)|(?:どういう|どんな|何を).{0,7}(?:作ってきた|実装した|自動化した|実績|事例)|(?:これまで|今まで).{0,8}(?:何を作った|実績|事例)|^(?:aiで何を作った|ai活用事例|実績|事例)$/u],
  ["tipsWeekly", /(?:週報|報告書).{0,12}(?:書き方|作り方|下書きを作|どう書|毎週同じ)|(?:ai|シート).{0,10}週報.{0,6}(?:下書き|作り方)/u],
  ["tipsReview", /(?:aiの下書き|aiの案|ai案|確認済み|確認状態).{0,12}(?:見分け|分け|管理|記録)|(?:記録|シート).{0,8}(?:本人の原文|確認状態)/u],
  ["tips", /ai(?:の)?(?:豆知識|小技|コツ)|(?:google|グーグル)(?:スプレッド)?シート(?:活用|の使い方|のコツ)|(?:aiとの会話|チャット).{0,12}(?:記録に|シートに|外部に|記録方法)|^豆知識(?:は|を|を教えて)?$/u],
  ["problemsTransfer", /(?:見積書|見積).{0,10}請求書.{0,15}(?:二度手間|二重入力|どうやって減ら|コツ)|請求書.{0,8}(?:打ち直しを減らすには|転記を減らすには)/u],
  ["problemsFee", /ai.{0,10}(?:契約|料金|課金).{0,14}(?:払ってるだけ|払っているだけ|ほぼ使っていない|見直し方)|(?:使っていない|使わない)ai契約/u],
  ["problems", /仕事の困り(?:事|ごと)|(?:仕事|業務)の(?:悩み|ムダ|面倒).{0,10}(?:どんな|具体|多い|例)|どの仕事から(?:ai|自動化)|(?:手作業|業務|仕事).{0,8}何から(?:減らせ|見直|始め|ai)/u],
  ["consultPrivacy", /(?:相談|資料).{0,12}(?:機密|個人情報|会社名|資料がない|資料なし)|(?:機密情報|個人情報|会社名|資料).{0,10}相談/u],
  ["consult", /(?:栄一|高村)に(?:どう|何を|なにを|どこから).{0,8}(?:相談|送)|(?:仕事|業務|ai|このline).{0,12}(?:相談方法|相談の仕方|相談の流れ|相談すると|相談には何)|(?:どう|どこから|何から)(?:やって)?(?:相談すれ|相談したら|相談できますか)|(?:line|栄一).{0,12}(?:相談|質問|申し込み).{0,10}(?:有料|お金|どう進|何を書く)|^(?:相談する|相談方法|相談の流れ|相談するとどうなる|相談しただけで料金|どう相談すれば)/u],
];

function directTopic(text) {
  return DIRECT.find(([, pattern]) => pattern.test(text))?.[0] || "";
}

function previousTopic(history, now = Date.now()) {
  const last = Array.isArray(history) ? history.at(-1) : null;
  const timestamp = Number(last?.timestamp);
  const memo = String(last?.operatorMemo || "");
  if (last?.sourceType !== "ai_reply" || !memo.startsWith(MEMO_PREFIX) ||
      !Number.isFinite(timestamp) || timestamp > now || now - timestamp > MAX_CONTEXT_AGE_MS) return "";
  const topic = memo.slice(MEMO_PREFIX.length);
  return TOPICS.has(topic) ? topic : "";
}

function followUp(text, previous) {
  if (!previous) return "";
  const stripped = text.replace(FOLLOW_UP_PREFIX, "");
  if (!stripped) return "";
  if (previous === "trial") {
    if (/^(?:1番|1つ目|最初|手作業)(?:は|の内容|って|を教えて|とは)?$/u.test(stripped)) return "trialManual";
    if (/^(?:2番|2つ目|ai料金)(?:は|の内容|って|を教えて|とは)?$/u.test(stripped)) return "trialFee";
    if (/^(?:3番|3つ目|ai活用)(?:は|の内容|って|を教えて|とは)?$/u.test(stripped)) return "trialSkill";
    if (/^(?:空き|枠|まだ出来る|まだできる|受付中|いつまで|現在も募集)(?:ある|は|はありますか|ですか)?$/u.test(stripped)) return "trialAvailability";
    if (/^(?:値段|料金|費用|いくら|どこまで|追加料金|いくらかかる|料金はいくら)(?:は|ですか|かかる)?$/u.test(stripped)) return "trialScope";
  }
  if (/^(?:実績|事例|実例|例)(?:は|ある|を教えて|を見たい|はある|ありますか)?$/u.test(stripped)) return "cases";
  if (/^(?:それ)?(?:うち|うちの会社|自分の仕事|自社|私の仕事|わたし)(?:で|に|でも|にも)(?:できる|出来る|使える|使えますか|できますか|使えそう|できそう|お願いできる)(?:の|かな|ですか)?$/u.test(stripped)) return previous + ":detail";
  if (/^(?:詳しく|くわしく|もう少し詳しく|もっと詳しく|具体的には|どうやる|どう進める|どう始める|何から始める|何から|それってどうやる|やり方は|申し込み方は|申し込むには)(?:教えて|教えてください)?$/u.test(stripped)) return previous + ":detail";
  if (/^(?:url|リンク|ページ|詳細ページ|どこで読める)(?:は|を|教えて|見せて|を教えて|ください)?$/u.test(stripped)) return previous + ":link";
  return "";
}

function workAiReply(stage, contextual) {
  return {
    replyText: WORK_AI_CONSULT[stage],
    richMenuTopic: WORK_AI_TOPIC,
    isConversationContinuing: contextual,
  };
}

function buildReply(intent, contextual) {
  if (DETAILS[intent]) {
    const [richMenuTopic, replyText] = DETAILS[intent];
    return { replyText, richMenuTopic, isConversationContinuing: contextual };
  }
  const [topic, mode] = intent.split(":");
  const content = MENU[topic];
  if (!content) return null;
  const replyText = mode === "detail" ? content.detail : mode === "link" ? `${content.title}\n${BASE_URL}${topic}.html` : content.summary;
  return { replyText, richMenuTopic: topic, isConversationContinuing: contextual };
}

function resolveRichMenu({ userMessage, conversationHistory, now } = {}) {
  const text = key(userMessage);
  if (!text || text.length > 300) return null;
  if (/^(?:この)?(?:リッチメニュー|lineメニュー|下のメニュー)(?:って何|の内容|の一覧|の中身|で何ができる|で何が出来る|を教えて|一覧を見せて|一覧)?$/u.test(text)) {
    return { replyText: "下のメニューには6つの入口があります。①AI活用事例 ②AI豆知識 ③仕事の困り事 ④5,000円のお試し ⑤栄一について ⑥相談する。たとえば「どんな事例がある？」と聞くと、このトーク内でご案内できます。" };
  }
  const direct = directTopic(text);
  if (direct) return buildReply(direct, false);
  if (WORK_AI_START.some(pattern => pattern.test(text))) return workAiReply("start", false);
  const previous = previousTopic(conversationHistory, now);
  if (previous === WORK_AI_TOPIC) {
    const stripped = text.replace(FOLLOW_UP_PREFIX, "");
    if (WORK_AI_SERVICES.some(pattern => pattern.test(stripped))) return workAiReply("services", true);
    if (WORK_AI_EFFICIENCY.test(stripped)) return workAiReply("efficiency", true);
  }
  const next = followUp(text, previous === WORK_AI_TOPIC ? "consult" : previous);
  return next ? buildReply(next, true) : null;
}

function richMenuMemo(topic) {
  return TOPICS.has(topic) ? MEMO_PREFIX + topic : "";
}

function isMenuProgramQuestion(userMessage) {
  const text = key(userMessage);
  const id = directTopic(text);
  const topic = DETAILS[id]?.[0] || id;
  return ["trial", "consult"].includes(topic) &&
    /料金|値段|いくら|税込|範囲|内容|どう|相談方法|相談の流れ|何|どこまで|選べる|空き/u.test(text);
}

module.exports = { resolveRichMenu, richMenuMemo, previousTopic, isMenuProgramQuestion };
