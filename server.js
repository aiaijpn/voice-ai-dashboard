"use strict";

require("dotenv").config();


const { log, error: logError } = require("./utils/logger");

const express = require("express");

const operatorProfileRoutes = require("./routes/operatorProfile");
const basicAuth = require("./middleware/basicAuth");
const healthRoutes = require("./routes/health");
const { warmV50 } = require("./services/v50");
const { DEFAULT_CONVERSATION_ENGINE, usesLineConsent } = require("./services/conversationEngine/defaults");
const { warmCommonSemantic } = require("./services/v40/semanticFaqRuntime");
const operatorPanelRoutes = require("./routes/operatorPanel");
const { createActionRouter } = require("./routes/actionBoard");
const { createActionBoard } = require("./repositories/actionBoard");
const operatorHistoryRoutes = require("./routes/operatorHistory");
const { createNotificationApi, createNotificationUi } = require("./routes/operatorNotification");
const { createInviteUi, consumeInviteCommand, consumeConnectionCommand, monitorDelivery } = require("./routes/notificationInvite");
const { consumeCommand } = require("./notifications/operatorTest");
const handoffRoutes = require("./routes/handoffs");
const { createMonitorMcp } = require("./routes/monitorMcp");
const { handoffService } = require("./services/handoffService");
const { createLineIngress } = require("./middleware/lineIngress");
const { validLineSignature } = require("./middleware/lineWebhookSignature");

const app = express();
const lineIngress = createLineIngress();
const APP_ENV = String(process.env.APP_ENV || "production").trim() || "production";

app.use("/api/operator", basicAuth, require("./middleware/operatorOrigin"), operatorProfileRoutes);

// 入口ログ（起動確認）
log("🚀 SERVER BOOT: server.js is running");
log("⏱️  BOOT TIME:", new Date().toISOString());
log("### ENTRY V3.53 ###");
log("🔧 APP_ENV:", APP_ENV);

// 環境変数の存在チェック（値は出さない）
const requiredEnv = [
  "CHANNEL_ACCESS_TOKEN",
  "LINE_CHANNEL_SECRET",
  "OPENAI_API_KEY",
  "OPENAI_MODEL",
  "SPREADSHEET_ID",
  "GOOGLE_SERVICE_ACCOUNT_JSON",
  "BASIC_USER",
  "BASIC_PASS",
];

for (const key of requiredEnv) {
  const ok = !!process.env[key];
  log(`🔧 ENV ${key}: ${ok ? "OK" : "MISSING"}`);
}

const { handleEvent } = require("./line/handler");

// ★ 口調（テイスト）をメモリ保持（実験機：最速）
globalThis.OPERATOR_AI_TONE = globalThis.OPERATOR_AI_TONE || "polite";

// JSONパース（LINE webhook受信）
app.use(express.json({
  limit: "2mb",
  verify(req, res, buffer) {
    if (req.path === "/webhook") req.rawLineBody = buffer;
  },
}));
// HTMLフォーム（operator panel）
app.use(express.urlencoded({ extended: false }));

app.use("/", healthRoutes);
app.use("/", createMonitorMcp(monitorDelivery));
app.use("/operator/handoffs", basicAuth, handoffRoutes);
app.use("/operator/conversations", basicAuth, operatorHistoryRoutes);
app.use("/operator/notifications/invites", basicAuth, createInviteUi());
app.use("/operator/notifications", basicAuth, createNotificationUi());
app.use("/api/notifications", createNotificationApi());
app.use("/operator/action", basicAuth, createActionRouter(createActionBoard({
  spreadsheetId: process.env.ACTION_SPREADSHEET_ID?.trim() || process.env.SPREADSHEET_ID?.trim(),
})));
app.use("/operator", basicAuth, operatorPanelRoutes);

// =============================
// Webhook受信
// =============================
app.post("/webhook", async (req, res) => {
  const secret = process.env.LINE_CHANNEL_SECRET?.trim();
  const verified = !!secret && validLineSignature(secret, req.rawLineBody, req.get("x-line-signature"));
  if (!verified) {
    return res.sendStatus(401);
  }
  const rid = Math.random().toString(16).slice(2, 8);
  const start = Date.now();

  try {
    log("========================================");
    log(`📩 [${rid}] POST /webhook received`);
    log(`📌 [${rid}] time=${new Date().toISOString()}`);
    log(
      `📌 [${rid}] headers x-line-signature=${
        req.headers["x-line-signature"] ? "present" : "none"
      }`
    );
    log(`📦 [${rid}] body keys=`, Object.keys(req.body || {}));

    const events = req.body?.events;
    if (!Array.isArray(events)) return res.sendStatus(400);
    log(`📨 [${rid}] events length=${events.length}`);

    res.status(200).send("OK");

    if (!events.length) {
      log(`⚠️  [${rid}] no events -> done`);
      return;
    }

    const tone = globalThis.OPERATOR_AI_TONE || "polite";

    const accepted = events.filter(lineIngress.admit);
    if (accepted.length < events.length) log(`[${rid}] LINE events skipped=${events.length - accepted.length}`);
    const results = await Promise.allSettled(
      accepted.map(async (ev, idx) => {
        log(
          `➡️  [${rid}] handleEvent start idx=${idx} type=${ev.type} msgType=${ev.message?.type}`
        );
        if (!await consumeConnectionCommand(ev, verified) && !await consumeInviteCommand(ev, verified) && !await consumeCommand(ev, verified)) {
          await handleEvent(ev, { tone, verified });
        }
        log(`✅ [${rid}] handleEvent done  idx=${idx}`);
      }).map(work => work.finally(lineIngress.finish))
    );

    const okCount = results.filter((r) => r.status === "fulfilled").length;
    const ng = results
      .map((r, i) => ({ r, i }))
      .filter((x) => x.r.status === "rejected")
      .map((x) => ({
        idx: x.i,
        reason: String(x.r.reason?.message || x.r.reason),
      }));

    log(`📊 [${rid}] results ok=${okCount} ng=${ng.length}`);
    if (ng.length) log(`❌ [${rid}] rejected details=`, ng);

    log(`⏱️  [${rid}] total ms=${Date.now() - start}`);
  } catch (err) {
    logError(
      `💥 [${rid}] webhook handler error:`,
      err?.response?.data || err?.message || err
    );
    logError(`⏱️  [${rid}] error total ms=${Date.now() - start}`);
  }
});

// ポート
if (require.main === module) {
  const PORT = process.env.PORT || 10000;
  app.listen(PORT, () => {
    log(`🟢 Server running on port ${PORT}`);
    void warmCommonSemantic();
    setInterval(() => { void handoffService.flushQueuedNotifications(); }, 60_000).unref();
    if (DEFAULT_CONVERSATION_ENGINE === "v50" || usesLineConsent(DEFAULT_CONVERSATION_ENGINE)) {
      void warmV50({ includeLineSummary: usesLineConsent(DEFAULT_CONVERSATION_ENGINE) });
    }
  });
}
module.exports = app;
