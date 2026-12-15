"use strict";

const express = require("express");
const { log } = require("../utils/logger");
const { v50Status } = require("../services/v50");
const { commonSemanticStatus } = require("../services/v40/semanticFaqRuntime");
const { DEFAULT_CONVERSATION_ENGINE } = require("../services/conversationEngine/defaults");

const router = express.Router();

// =============================
// ヘルスチェック
// =============================
router.get("/", (req, res) => {
  log("✅ GET / healthcheck");
  res.status(200).send("ok");
});

router.get("/healthz", (req, res) => {
  const appEnv = String(process.env.APP_ENV || "production").trim() || "production";

  res.status(200).json({
    ok: true,
    time: new Date().toISOString(),
    appEnv,
    conversationV40: "no-theme-lock-v1",
    defaultConversationEngine: DEFAULT_CONVERSATION_ENGINE,
    conversationV53: "signed-limited-line-intake-v1",
    conversationV52: "work-scope-v1",
    conversationV50: "context-first-v1",
    conversationV50Probe: v50Status(),
    consultationHandoffV51: "line-summary-opt-in-v1",
    consultationHandoffV50: "summary-consent-v1",
    terminologyV50: "context-explanation-v3",
    richMenuV40: "six-pages-v1",
    trialPricingRevision: "5000-jpy-v1",
    workAiConsultationV40: "context-v1",
    commonFaqV40: "active-only-v1",
    commonFaqSemanticV40: commonSemanticStatus(),
    operatorDashboard: "user-history-v1",
    operatorNotification: "daily-policy-v2",
    operatorSelfDailyLimit: "unlimited-by-default-v1",
    notificationInvitation: "invite-fixed-trial-deadline-v6",
    monitorTrialLimit: "operator-configurable-v1",
    monitorLineDelivery: "mcp-authorization-mobile-v2",
  });
});

// ===============================
// Health Check（Renderスリープ対策）
// ===============================
router.get("/health", (req, res) => {
  res.status(200).send("ok");
});

module.exports = router;
