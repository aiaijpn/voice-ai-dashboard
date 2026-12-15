"use strict";

"use strict";

/**
 * services/conversationEngine/index.js
 *
 * 役割:
 * - 使用する会話エンジンを決定する
 * - v35 / v37 / v40 を呼ぶ
 * - 共通返却契約（serviceResponse）を保証する
 * - 共通 data shape を保証する
 */

const { success, fail } = require("../../utils/serviceResponse");
const { runV35 } = require("../v35");
const { runV37 } = require("../v37");
const { runV40 } = require("../v40");
const { runV50, makeContext } = require("../v50");
const { DEFAULT_CONVERSATION_ENGINE, noThemeLock, usesLineConsent, usesWorkScope } = require("./defaults");
const { checkWorkScope } = require("../v52/workScope");
const { isMenuProgramQuestion } = require("../v40/richMenu");
const {
  classifyConsultationIntake,
  buildConsultationIntakeReply,
} = require("../companyThemePolicy/consultationIntake");

function getEngineVersion(params = {}) {
  const fromParams = String(params.currentEngine || "").trim().toLowerCase();
  if (fromParams) {
    return fromParams;
  }

  return String(process.env.CONVERSATION_ENGINE_VERSION || DEFAULT_CONVERSATION_ENGINE)
    .trim()
    .toLowerCase();
}

function normalizeEngineData(result = {}) {
  return {
    replyText: String(result.replyText || "").trim(),
    topicLabel: String(result.topicLabel || "【テーマ無し】").trim(),
    companyId: result.companyId || null,
    matchedCompanyId: result.matchedCompanyId || null,
    currentCompanyId: result.currentCompanyId || null,
    isConversationContinuing: Boolean(result.isConversationContinuing),
    ...(result.lineHandoffSummary ? { lineHandoffSummary: result.lineHandoffSummary } : {}),
    ...(result.handoffOffer === true ? { handoffOffer: true } : {}),
    ...(result.handoffRequested === true ? { handoffRequested: true } : {}),
    ...(result.richMenuTopic ? { richMenuTopic: result.richMenuTopic } : {}),
  };
}

async function runConversationEngine(params = {}) {
  try {
    const engineVersion = getEngineVersion(params);

    if (engineVersion === "off") {
      return success(
        {
          replyText: "OFFです。AI会話は停止中です。",
          topicLabel: "【OFF】",
          companyId: null,
          matchedCompanyId: null,
          currentCompanyId: null,
          isConversationContinuing: false,
        },
        "conversation engine ok: off"
      );
    }

    const workScope = usesWorkScope(engineVersion);
    const lineConsent = usesLineConsent(engineVersion);
    const contextFirst = engineVersion === "v50" || lineConsent;
    if (workScope) {
      const replyText = await checkWorkScope({
        rid: params.rid,
        userMessage: params.userMessage,
        history: makeContext(params.conversationHistory),
      });
      if (replyText) return success(normalizeEngineData({ replyText }), "v52 scope clarification");
    }

    const intake = classifyConsultationIntake(
      params.userMessage, noThemeLock(engineVersion) ? "" : params.forcedTheme
    );
    const programQuestion = noThemeLock(engineVersion) && intake?.action === "accept" &&
      intake.companyId === "takamura_ai" && isMenuProgramQuestion(params.userMessage);
    const continuedAutomation = lineConsent && intake?.action === "accept" &&
      intake.companyId === "takamura_ai" &&
      makeContext(params.conversationHistory).some(row => row.speaker === "利用者");
    const useIntake = intake && (!workScope || intake.companyId === "takamura_ai");
    if (useIntake && !programQuestion && !continuedAutomation && !(contextFirst && intake.action === "clarify")) {
      return success(
        normalizeEngineData(buildConsultationIntakeReply(intake)),
        `consultation intake: ${intake.action}`
      );
    }

    let rawResult = null;

    if (contextFirst) {
      rawResult = await runV50({ ...params, lineConsent, workScope, continuedAutomation });
    } else if (engineVersion === "v40") {
      rawResult = await runV40(params);
    } else if (engineVersion === "v37" || engineVersion === "v381") {
      rawResult = await runV37(params);
    } else {
      rawResult = await runV35(params);
    }

    /**
     * v35 / v37 が serviceResponse 契約で返す場合
     */
    if (rawResult && typeof rawResult === "object" && "success" in rawResult) {
      if (!rawResult.success) {
        return fail(
          rawResult.message || `conversation engine failed: ${engineVersion}`,
          rawResult.data || null
        );
      }

      return success(
        normalizeEngineData(rawResult.data || {}),
        rawResult.message || `conversation engine ok: ${engineVersion}`
      );
    }

    /**
     * v35 / v37 が data本体だけ返す場合
     * 初期移行期間の吸収用
     */
    return success(
      normalizeEngineData(rawResult || {}),
      `conversation engine ok: ${engineVersion}`
    );
  } catch (error) {
    return fail(
      error?.message || "runConversationEngine failed",
      null
    );
  }
}

module.exports = {
  runConversationEngine,
  normalizeEngineData,
  getEngineVersion,
};
