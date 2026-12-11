"use strict";

const { saveConversationHistory } = require("./historyService");
const { sendReply, markAsRead } = require("../modules/lineSender");

const COMPANY_ID = "takamura_ai";
const CHOICES = ["①", "②", "③"];
const CHOICE_TOKEN = /^([①②③1-3１-３])([\s\S]*)$/u;
const SELECTION_ENDING = /^(?:\s*番)?(?:\s*(?:です|で(?:お願いします)?|お願いします|を希望(?:します)?|をお願いします))?[。！!]*$/u;
const POLITE_SELECTION_ENDING = /^(?:\s*番)?\s*(?:で\s*)?(?:よろしく|宜しく)(?:\s*お願い(?:します|いたします)?)?[。！!]*$/u;
const CONTEXT_SEPARATOR = /^[\s、,。.！!:：)）＋+]+/u;

function parseOfferSelection(text) {
  const match = String(text ?? "").trim().match(CHOICE_TOKEN);
  if (!match) return null;
  const [, token, tail] = match;
  const choice = CHOICES[Number(token.normalize("NFKC")) - 1];
  const typed = /^[1-3１-３]$/u.test(token);
  if (SELECTION_ENDING.test(tail) || POLITE_SELECTION_ENDING.test(tail)) return { choice, details: "", typed };

  // Unlike a circled choice, a typed digit can start a date, count or ordinary number.
  let details = tail.replace(/^\s*番(?=[\s、,。.!！:：)）]|です|でお願い|を希望|をお願い)/u, "")
    .replace(/^\s*(?:です|で(?:お願いします)?|お願いします|を希望(?:します)?|をお願いします)(?=[\s、,。.!！:：])/u, "");
  if (typed && !CONTEXT_SEPARATOR.test(details)) return null;
  details = details.replace(CONTEXT_SEPARATOR, "");

  // Do not turn another choice, a comparison or an inquiry about an option into a request.
  if (!details || /^(?:(?:と|や|か|または|も|及び)[\s、,]*)?\p{N}/u.test(details) ||
      /^(?:について|の(?:内容|違い|料金|意味|説明|詳細)|ではなく|じゃなく|は?(?:不要|キャンセル|取り消)|は(?:希望しない|選ばない))/u.test(details) ||
      (typed && /^(?:件|個|名|人|日|月|年|回|週|時|分|円|万円|割|冊|枚|本|台|倍|歳)(?=[\s、,。]|あります|です|にな|を|の|で|から|ごろ|ほど|$)/u.test(details))) return null;
  return { choice, details, typed };
}

function readOfferChoice(text) {
  return parseOfferSelection(text)?.choice ?? null;
}

function buildOfferReceipt(choice, details) {
  const receipt = `${choice}のご希望を受け付けました。`;
  if (!details) return `${receipt}内容を確認して、高村からこのLINEでご連絡します。`;

  let acknowledgment = "メッセージもお送りいただき、ありがとうございます。";
  if (/情報交換.*(?:お願い|したい|できれ|しませんか)/u.test(details)) {
    acknowledgment = "情報交換のお声がけをありがとうございます。";
  } else if (/(?:日程|面談|打ち合わせ).*(?:相談したい|お願い|したい|できれ|できますか)/u.test(details)) {
    acknowledgment = "日程のご相談も承りました。";
  }
  return `${receipt}\n${acknowledgment}高村からこのLINEでお返事します。`;
}

async function sendOfferReceipt(input, { save = saveConversationHistory, reply = sendReply, markRead = markAsRead } = {}) {
  const { choice, details, text, botId, userId, replyToken, markAsReadToken, alreadyRecorded = false } = input;
  const owner = { botId, userId, companyId: COMPANY_ID };
  const response = buildOfferReceipt(choice, details);

  if (!alreadyRecorded) {
    const saved = await save({ ...owner, sourceType: "user_message", userMessage: text });
    if (!saved?.success) throw new Error("Cannot record offer choice");
  }

  const sent = await reply(replyToken, [{ type: "text", text: response }]);
  if (sent?.success) {
    if (markAsReadToken) await markRead(markAsReadToken);
    const saved = await save({
      ...owner, sourceType: "ai_reply", aiReply: response, operatorMemo: "fixed offer receipt",
    });
    if (!saved?.success) console.error("offer receipt: reply history was not saved");
  } else {
    console.error("offer receipt: LINE did not confirm the reply");
  }
  // Always pass the recorded request to the operator, even if the receipt failed.
  return { companyId: COMPANY_ID };
}

module.exports = { parseOfferSelection, readOfferChoice, sendOfferReceipt };
