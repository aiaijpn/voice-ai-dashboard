"use strict";

const { saveConversationHistory } = require("./historyService");
const { sendReply, markAsRead } = require("../modules/lineSender");

const FILLER = /^(?:ちょっと|あの[ー〜～]*|え[っー]と|う[ー〜～]ん|なんか|あ{3,}|あいうえお|(?:asdf|qwerty)+)$/iu;
const HOW_TO = /^(?:(?:(?:何|なに)を|どう)?送(?:れば|ったら)|(?:どう(?:やって)?|何から|なにから)相談すれば)(?:いい|良い|よい)(?:ですか|の(?:ですか)?)?$/u;
const ASK_HOW = /^相談の(?:仕方|しかた|方法)(?:を教えて(?:ください)?|は)?$/u;

function buildIntakeGuidance(text, { restrictedCommand = false } = {}) {
  const raw = String(text ?? "").trim();
  if (restrictedCommand || /^[\p{P}\s+=＊]+$/u.test(raw)) {
    return "メッセージありがとうございます。ご相談でしたら、気になっていることをひとこと送ってください。";
  }
  // Keep the rules narrow. Real messages, thank-yous and emoji alone are not ambiguous inputs here.
  const words = raw.replace(/[\s。？！?!、,.…]+$/u, "");
  if (HOW_TO.test(words) || ASK_HOW.test(words)) {
    return "たとえば「毎週の集計に時間がかかる」のように、仕事で手間に感じていることを一つ送ってください。";
  }
  if (FILLER.test(words)) {
    return "どんなことが気になっていますか？ まだまとまっていなくても、わかるところからで大丈夫です。";
  }
  return "";
}

async function sendIntakeGuidance(input, replyText) {
  const { botId, userId, text, replyToken, markAsReadToken } = input;
  if (!replyToken) return;

  const sent = await sendReply(replyToken, [{ type: "text", text: replyText }]);
  if (sent?.success && markAsReadToken) await markAsRead(markAsReadToken);

  const context = { botId, userId, companyId: "" };
  const received = await saveConversationHistory({ ...context, sourceType: "user_message", userMessage: text });
  if (!received?.success) console.error("intake guidance: input history was not saved");
  if (sent?.success) {
    const saved = await saveConversationHistory({
      ...context, sourceType: "ai_reply", aiReply: replyText, operatorMemo: "fixed intake guidance",
    });
    if (!saved?.success) console.error("intake guidance: reply history was not saved");
  }
}

module.exports = { buildIntakeGuidance, sendIntakeGuidance };
