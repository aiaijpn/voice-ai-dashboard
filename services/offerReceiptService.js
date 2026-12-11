"use strict";

const { saveConversationHistory } = require("./historyService");
const { sendReply, markAsRead } = require("../modules/lineSender");

const COMPANY_ID = "takamura_ai";

function readOfferChoice(text) {
  const match = String(text ?? "").trim().match(/^([①②③1-3１-３])(?:\s*番)?(?:\s*(?:です|で(?:お願いします)?|お願いします|を希望(?:します)?|をお願いします))?[。！!]*$/u);
  if (!match) return null;
  const index = Number(match[1].normalize("NFKC")) - 1;
  return ["①", "②", "③"][index] ?? null;
}

async function sendOfferReceipt(input, { save = saveConversationHistory, reply = sendReply, markRead = markAsRead } = {}) {
  const { choice, text, botId, userId, replyToken, markAsReadToken, alreadyRecorded = false } = input;
  const owner = { botId, userId, companyId: COMPANY_ID };
  const response = `${choice}のご希望を受け付けました。内容を確認して、高村からこのLINEでご連絡します。`;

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

function usesNumericOfferChoice(text) {
  return /^[1-3１-３]/u.test(String(text ?? "").trim());
}

module.exports = { readOfferChoice, usesNumericOfferChoice, sendOfferReceipt };
