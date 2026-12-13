"use strict";

const { sendPush } = require("../modules/lineSender");
const { createDailyNotifier } = require("./dailyPolicy");
const { store } = require("../repositories/operatorNotificationRepository");

const purpose = "operator-test";
const message = "コウメイ君からのテスト通知です";
function operator(env = process.env) {
  const id = (env.NOTIFICATION_OPERATOR_LINE_ID || env.HANDOFF_OPERATOR_LINE_ID || "").trim();
  return env.LINE_CHANNEL_SECRET?.trim() && /^U[0-9a-fA-F]{32}$/.test(id) ? id : null;
}
const notifier = createDailyNotifier({
  store,
  defaultToUnlimited:true,
  recipient:operator, messages:{ [purpose]:message },
  deliver: async ({ recipient, text, retryKey }) =>
    Boolean((await sendPush(recipient, [{ type:"text", text }], { retryKey })).success),
});
async function consumeCommand(event, verified, authorize = notifier.authorize) {
  if (event?.type !== "message" || event.message?.type !== "text") return false;
  const text = String(event.message.text ?? "").trim();
  if (!/^通知許可(?:[\s　]|$)/u.test(text)) return false;
  const match = text.match(/^通知許可[ \t　]+([0-9a-f]{64})$/u);
  if (match && verified === true && event.source?.type === "user" && event.mode !== "standby") {
    await authorize({ proof:match[1], actor:event.source.userId, issuedAt:Number(event.timestamp), purpose });
  }
  // Authorization command is internal. It must never trigger a second LINE message or be logged as a conversation.
  return true;
}

module.exports = { notifier, consumeCommand, purpose, operator };
