"use strict";

/**
 * line/handler.js
 *
 * LINE Webhook の入口
 *
 * ADR-015
 * 会話履歴は historyService に統一
 * handler では履歴管理を行わない
 *
 * handler の責務
 * - LINEイベント受信
 * - ユーザー入力取得
 * - messageService 呼び出し
 * - LINE返信
 * - 既読処理
 */

const { log, error: logError } = require("../utils/logger");

const { processMessage } = require("../services/messageService/index");
const { executeCommand } = require("../services/commandService");
const { getCommandState } = require("../services/commandStateService");
const { isLineOperator } = require("./operator");
const { DEFAULT_CONVERSATION_ENGINE, noThemeLock } = require("../services/conversationEngine/defaults");
const { isMenuProgramQuestion } = require("../services/v40/richMenu");
const lineSender = require("../modules/lineSender");
const { parseChoice, PREFIX } = require("../services/v51/lineOffer");
const { handoffService, dashboardCommand } = require("../services/handoffService");
const { parseOfferSelection, sendOfferReceipt } = require("../services/offerReceiptService");
const { buildIntakeGuidance, sendIntakeGuidance } = require("../services/intakeGuidanceService");

log("📦 handler.js loaded:", new Date().toISOString());

/**
 * LINEアクセストークン
 */
const CHANNEL_ACCESS_TOKEN = process.env.CHANNEL_ACCESS_TOKEN;
// The no-topic marker is routing metadata, not part of a customer-facing LINE reply.
const INTERNAL_NO_TOPIC_LINE = /^[ 	　]*【テーマ無し】(?:[ 	　]*⇒[ 	　]*協賛企業から選択)?[ 	　]*(?:\r?\n|$)/gmu;

log("🔧 ENV CHECK (handler)");
log(" - CHANNEL_ACCESS_TOKEN:", CHANNEL_ACCESS_TOKEN ? "OK" : "MISSING");

/**
 * LINEイベント処理
 */
const handleEventCore = async (event, ctx = {}) => {

  const rid = Math.random().toString(16).slice(2, 8);

  try {

    log("========================================");
    log(`➡️ [${rid}] handleEvent start`);
    log(`type=${event.type}`);
    log(`messageType=${event.message?.type}`);

    /**
     * テキストメッセージ以外は処理しない
     */
    if (event.type !== "message" || event.message?.type !== "text") {

      log(`⚠️ [${rid}] Not text message`);
      return;

    }

    /**
     * ユーザー発言
     */
    const userText = event.message.text;

    log(`📝 [${rid}] userText=`, userText);

    const markAsReadToken = event.message?.markAsReadToken;

    /**
     * コンテキスト情報
     */
    const tone = String(ctx.tone || "polite");

    const bot_id = process.env.BOT_ID || "voice-ai-dashboard";

    const userId = event.source?.userId || "";

    /**
     * コマンド処理
     * ユーザー入力がコマンドかどうか先に判定
     */
    const allowEngineSwitch = isLineOperator(event, ctx.verified);
    const commandResult = await executeCommand({
      allowEngineSwitch,
      botId: bot_id,
      userId,
      text: userText,
    });

    if (commandResult?.success && commandResult?.data?.handled) {
      const replyText = commandResult.data.replyText || "受け付けました。";

      const sendResult = await lineSender.sendReply(
        event.replyToken,
        [
          {
            type: "text",
            text: replyText,
          },
        ]
      );

      if (!sendResult?.success) {
        logError(`❌ [${rid}] LINE send failed:`, sendResult?.message || "unknown error");
      } else {
        await lineSender.markAsRead(markAsReadToken);
      }

      return;
    }

    /**
     * messageService 呼び出し
     *
     * ADR-015
     * 履歴処理は service 層で実行
     */
    const result = await processMessage({
      allowEngineSwitch,

      rid,
      bot_id,
      userId,

      text: userText,
      aiInputText: userText,

      tone,

    });

    /**
     * AI処理失敗
     */
    if (!result?.success) {

      logError(`❌ [${rid}] service fail:`, result?.message || "unknown error");

      return;

    }

    /**
     * AI返信
     */
    const replyText = String(result?.data?.replyText || "").replace(INTERNAL_NO_TOPIC_LINE, "").trim() || "受信しました";

    log(`🧩 [${rid}] service result message=`, result.message);
    log(`🧩 [${rid}] service replyText=`, replyText);

    /**
     * LINE返信
     */
    log(`📤 [${rid}] sending reply`);

    const offer = result.data?.lineHandoffSummary &&
      await ctx.makeOffer?.(result.data.lineHandoffSummary);
    const messages = [{ type: "text", text: replyText }, ...(offer ? [offer] : [])];
    const sendResult = await lineSender.sendReply(event.replyToken, messages);

    if (!sendResult?.success) {

      logError(`❌ [${rid}] LINE send failed:`, sendResult?.message || "unknown error");

      return result.data;

    }

    log(`🎉 [${rid}] LINE reply success`);

    await lineSender.markAsRead(markAsReadToken);

    log(`⬅️ [${rid}] handleEvent done`);
    return result.data;

  } catch (e) {

    logError("💥 Handler error:", e.response?.data || e.message || e);

  }

};

async function handleEvent(event, ctx = {}) {
  if (event?.mode === "standby") return;
  if (event?.type === "postback" && String(event.postback?.data || "").startsWith(PREFIX)) {
    const selection = parseChoice(event.postback.data);
    if (!selection || !ctx.verified || event.source?.type !== "user" || !event.replyToken) return;
    const messages = await handoffService.answerOffer({
      ...selection, botId: process.env.BOT_ID || "voice-ai-dashboard", userId: event.source.userId,
      verified: ctx.verified, eventId: event.webhookEventId,
    });
    if (messages) await lineSender.sendReply(event.replyToken, messages);
    return;
  }
  const normal = (makeOffer) => handleEventCore(event, { ...ctx, makeOffer });
  if (event?.type !== "message" || event.message?.type !== "text") return normal();
  const dashboard = dashboardCommand(event.message.text, event.source);
  if (dashboard?.replyText) {
    if (event.replyToken) {
      const sent = await lineSender.sendReply(event.replyToken, [{ type: "text", text: dashboard.replyText }]);
      if (sent?.success && event.message.markAsReadToken) await lineSender.markAsRead(event.message.markAsReadToken);
    }
    return;
  }
  if (event.source?.type !== "user" || (dashboard && !event.source.userId)) return dashboard ? undefined : normal();
  const input = {
    botId: process.env.BOT_ID || "voice-ai-dashboard",
    userId: event.source.userId,
    eventId: String(event.webhookEventId || event.message.id || ""),
    eventTime: Number(event.timestamp),
    verified: ctx.verified === true,
    text: event.message.text,
  };
  const delivery = { replyToken: event.replyToken, markAsReadToken: event.message.markAsReadToken };
  const selection = parseOfferSelection(input.text);
  if (!selection || !input.userId) {
    let guidance = input.userId && buildIntakeGuidance(input.text, { restrictedCommand: Boolean(dashboard) });
    if (guidance && !dashboard && isMenuProgramQuestion(input.text)) {
      const settings = isLineOperator(event, ctx.verified) && await getCommandState({ botId: input.botId, userId: input.userId });
      const engine = settings?.data?.currentEngine || DEFAULT_CONVERSATION_ENGINE;
      if (noThemeLock(engine)) guidance = "";
    }
    return handoffService.inbound(input, guidance ? () => sendIntakeGuidance({ ...input, ...delivery }, guidance) : normal, {
      replyWithOffer: guidance ? undefined : normal,
    });
  }
  const receive = { ...input, ...selection, ...delivery };
  return handoffService.inbound(input, async () => {
    if (selection.typed && !selection.details) {
      const state = await getCommandState({ botId: input.botId, userId: input.userId });
      // Keep bare numbers reserved while a different numbered menu is awaiting a choice.
      const engine = isLineOperator(event, ctx.verified) ? state?.data?.currentEngine : DEFAULT_CONVERSATION_ENGINE;
      if (!noThemeLock(engine) &&
          Array.isArray(state?.data?.pendingThemeConfirm?.candidates) &&
          state.data.pendingThemeConfirm.candidates.length > 0) return normal();
    }
    return sendOfferReceipt(receive);
  }, {
    acknowledgeHeld: () => sendOfferReceipt({ ...receive, alreadyRecorded: true }),
  });
}

module.exports = {
  handleEvent,
};