"use strict";

const { saveConversationHistory } = require("./historyService");
const { sendReply } = require("../modules/lineSender");

const COMPANY_ID = "takamura_ai";

function readOfferChoice(text) {
  // The flyer asks for circled choices. Plain digits still belong to the
  // existing numbered theme selector or an ordinary conversation.
  const match = String(text ?? "").trim().match(/^([①②③])(?:\s*(?:です|お願いします|を希望(?:します)?|をお願いします))?[。！!]*$/u);
  return match ? match[1] : null;
}

async function sendOfferReceipt(input, { save = saveConversationHistory, reply = sendReply } = {}) {
  const { choice, text, botId, userId, replyToken, alreadyRecorded = false } = input;
  const owner = { botId, userId, companyId: COMPANY_ID };
  const response = `${choice}のご希望を受け付けました。内容を確認して、高村からこのLINEでご連絡します。`;

  if (!alreadyRecorded) {
    const saved = await save({ ...owner, sourceType: "user_message", userMessage: text });
    if (!saved?.success) throw new Error("Cannot record offer choice");
  }

  const sent = await reply(replyToken, [{ type: "text", text: response }]);
  if (sent?.success) {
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

module.exports = { readOfferChoice, sendOfferReceipt };
