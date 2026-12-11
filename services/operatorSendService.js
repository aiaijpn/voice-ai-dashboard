"use strict";

/*
  ADR-013D
  operator send を service 化

  目的
  --------------------------------
  routes/operatorPanel.js から
  個別送信ロジックを分離する。

  route は
    ・入力受付
    ・service呼び出し
    ・レスポンス返却

  のみとし、

  業務ロジックは
    services/
  に集約する。

  これにより

  server.js
  routes
  services

  の責務が明確になる。
*/

const { log, error: logError } = require("../utils/logger");
const { saveAdminMessageHistory } = require("./adminMessageService");
const { saveConversationHistory } = require("./historyService");
const { success, fail } = require("../utils/serviceResponse");
const lineSender = require("../modules/lineSender");

/*
  sendOperatorMessage

  Operator Panel からの
  個別送信を処理する service。

  処理の流れ

  ①入力チェック
  ②LINE push API送信
  ③admin_message 保存
  ④ai_reply mirror 保存
*/
async function sendOperatorMessage(input = {}) {
  /*
    入力正規化
    ----------------------------
    routeから渡された値を
    安全に文字列化
  */
  const botId = String(input.botId || "").trim();
  const userId = String(input.userId || "").trim();
  const message = String(input.message || "").trim();

  /*
    入力チェック
    ----------------------------
    必須項目
  */
  if (!botId) return fail("botId is required");
  if (!userId) return fail("userId is required");
  if (!message) return fail("message is required");

  let delivered = false;
  try {
    /*
      ログ
      ----------------------------
      operator送信開始
    */
    log("========================================");
    log("📨 OPERATOR direct send requested");
    log("⏱️  time:", new Date().toISOString());
    log("🤖 botId:", botId);
    log("👤 userId:", userId);
    log("📝 message length:", message.length);

    const sendResult = await lineSender.sendPush(userId, [
      {
        type: "text",
        text: message,
      },
    ], { retryKey: input.retryKey });

    if (!sendResult.success) {
      return fail(sendResult.message || "LINE push failed", {
        botId,
        userId,
        lineResult: sendResult.data || null,
      });
    }

    delivered = true;

    /*
      LINE送信成功
    */
    log("✅ OPERATOR LINE push success", {
      botId,
      userId,
      lineResult: sendResult.data || null,
    });

    /*
      --------------------------------
      admin_message 保存
      --------------------------------

      Operator送信は
      conversation_history に

      admin_message

      として保存する。
    */
    const adminHistoryResult = await saveAdminMessageHistory({
      botId,
      userId,
      messageText: message,
      operatorMemo: input.mirror === false ? "human handoff reply" : "operator panel send",
      companyId: input.companyId,
      timestamp: Date.now(),
    });

    if (!adminHistoryResult.success) {
      logError("❌ OPERATOR admin_message history save failed", {
        botId,
        userId,
        message: adminHistoryResult.message,
        data: adminHistoryResult.data || null,
      });

      return fail(
        `message sent but admin_message history save failed: ${adminHistoryResult.message}`,
        {
          step: "saveAdminMessageHistory",
          delivered: true,
          botId,
          userId,
        }
      );
    }

    log("✅ OPERATOR admin_message history saved");

    if (input.mirror === false) {
      return success({ delivered: true }, "operator handoff reply sent");
    }

    /*
      --------------------------------
      ai_reply mirror 保存
      --------------------------------

      次回AI会話時に
      assistant発話として
     履歴に参照させるため

      ai_reply
      としても保存する。
    */
    const aiReplyHistoryResult = await saveConversationHistory({
      botId,
      userId,

      timestamp: Date.now(),

      userMessage: "",
      aiReply: message,

      operatorMemo: "operator panel send (assistant mirror)",

      manualSend: false,
      sourceType: "ai_reply",

      unresolvedQ: false,
    });

    if (!aiReplyHistoryResult.success) {
      logError("❌ OPERATOR ai_reply mirror save failed", {
        botId,
        userId,
        message: aiReplyHistoryResult.message,
        data: aiReplyHistoryResult.data || null,
      });

      return fail(
        `message sent and admin history saved but ai_reply mirror save failed: ${aiReplyHistoryResult.message}`,
        {
          step: "saveConversationHistory",
          delivered: true,
          botId,
          userId,
        }
      );
    }

    log("✅ OPERATOR ai_reply mirror history saved");

    /*
      最終成功
    */
    log("✅ OPERATOR direct send success");

    return success("operator send success", {
      botId,
      userId,
      messageLength: message.length,
      lineResult: sendResult.data || null,
    });
  } catch (err) {
    /*
      LINE API エラー
    */
    const status = err?.response?.status;
    const data = err?.response?.data;

    logError(
      "❌ OPERATOR direct send failed:",
      status,
      data || err?.message || err
    );

    return fail(
      `direct send failed: ${status || ""} ${JSON.stringify(data || {})}`,
      {
        botId,
        userId,
        status: status || null,
        delivered,
        error: data || err?.message || String(err),
      }
    );
  }
}

/*
  export
*/
module.exports = {
  sendOperatorMessage,
};
