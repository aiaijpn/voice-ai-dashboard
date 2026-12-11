"use strict";

const express = require("express");
const origin = require("../middleware/operatorOrigin");
const { frame } = require("../views/operator");
const { notifier, purpose, operator } = require("../notifications/operatorTest");
const codes = { accepted:200, ready:200, sending:409, invalid:401, awaiting_approval:403, expired:410, unavailable:503, not_confirmed:502 };

function createNotificationApi(service = notifier) {
  const router = express.Router();
  router.use((req,res,next) => { res.set("Cache-Control","no-store"); next(); });
  const token = (req) => req.get("authorization")?.match(/^Bearer ([0-9a-f]{64})$/)?.[1];
  const respond = (res,state) => res.status(codes[state] || 500).json({ state });
  router.get("/self-test", (req,res) => respond(res,service.status(token(req),purpose)));
  router.post("/self-test", async (req,res) => {
    // The test accepts no message or recipient from the caller.
    if (req.body != null && (typeof req.body !== "object" || Object.keys(req.body).length)) return res.status(400).json({state:"unexpected_body"});
    return respond(res,await service.send(token(req),purpose));
  });
  return router;
}
function createNotificationUi() {
  const router = express.Router();
  router.use(origin);
  router.get("/", (req,res) => res.send(frame("自分宛て通知", `<h2>自分宛て通知</h2>
    <section class="card lead"><h3>コウメイ君からのテスト通知</h3>
    <p class="sub">送信先は登録済みの管理者本人のみ。友だち全員への配信はできません。</p>
    <p>${operator() ? "このダッシュボードでのログイン共有は不要です。" : "この環境では管理者のLINEが未設定です。"}</p>
    <p>チャットが発行した「通知許可」の1行を、ご自身のLINEから栄一 LINE公式へ送ってください。許可は20分間、指定された日本語のテスト通知1通分のみです。</p>
    <p class="sub">許可の操作だけでは通知は送られません。</p></section>`, "notifications")));
  return router;
}
module.exports = { createNotificationApi, createNotificationUi };
