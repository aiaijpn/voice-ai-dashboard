"use strict";

const express = require("express");
const origin = require("../middleware/operatorOrigin");
const { esc, frame, clock } = require("../views/operator");
const { notifier, purpose, operator } = require("../notifications/operatorTest");
const { validPolicy } = require("../notifications/dailyPolicy");
const codes = { accepted:200, ready:200, sending:409, invalid:401, invalid_request:400,
  awaiting_approval:403, expired:410, unavailable:503, not_confirmed:502, daily_limit:429 };

function createNotificationApi(service = notifier) {
  const router = express.Router();
  router.use((req,res,next) => { res.set("Cache-Control","no-store"); next(); });
  const token = (req) => req.get("authorization")?.match(/^Bearer ([0-9a-f]{64})$/)?.[1];
  const id = (req) => req.get("idempotency-key");
  const respond = (res,result) => {
    const {state,expiresAt,remaining,resetAt} = result;
    return res.status(codes[state] || 500).json({ state,expiresAt,remaining,resetAt });
  };
  router.get("/self-test", async (req,res) => {
    try { return respond(res,await service.status(token(req),purpose,id(req))); }
    catch { return res.status(503).json({state:"unavailable"}); }
  });
  router.post("/self-test", async (req,res) => {
    // The test accepts no message or recipient from the caller.
    if (req.body != null && (typeof req.body !== "object" || Object.keys(req.body).length)) return res.status(400).json({state:"unexpected_body"});
    try { return respond(res,await service.send(token(req),purpose,id(req))); }
    catch { return res.status(503).json({state:"unavailable"}); }
  });
  return router;
}
function createNotificationUi(service = notifier) {
  const router = express.Router();
  const base = "/operator/notifications";
  router.use(origin);
  const show = (title,body) => frame(title,`<h2>${esc(title)}</h2>${body}`,"notifications");
  const unavailable = (res) => res.status(503).send(show("自分宛て通知","<p>設定の読み込み、または保存を確認できませんでした。</p>"));
  router.get("/", async (req,res) => {
    try {
      const cfg = await service.policy();
      return res.send(show("自分宛て通知", `
        ${req.query.saved === "1" ? '<p class="status" role="status">通知設定を保存しました。</p>' : ""}
        <section class="card lead"><h3>通知の設定</h3>
        <form method="post" action="${base}/settings">
          <label class="label">翌日の許可終了時刻（日本時間）<input type="time" name="cutoff" value="${esc(cfg.cutoff)}" required></label>
          <label class="label">1日あたりの送信上限（通）<input type="number" name="dailyLimit" value="${esc(cfg.dailyLimit)}" min="0" step="1" required aria-describedby="daily-limit-note"></label>
          <p class="sub" id="daily-limit-note">0は、栄一本人宛ての独自の日次上限なしです。LINE公式アカウント側の上限と、通知許可の有効期限は変わりません。</p>
          <p class="sub">終了時刻の変更は次に発行する許可から、送信上限の変更はすぐに適用します。</p>
          <button class="primary">設定を保存</button>
        </form></section>
        <section class="card"><h3>現在の利用状況</h3><p>${esc(cfg.used)}通使用${cfg.dailyLimit === 0 ? "（独自の日次上限なし）" : "（上限 " + esc(cfg.dailyLimit) + "通）"}</p>
        <p class="sub">次の枠への切り替え ${esc(clock(cfg.resetAt))}（日本時間）</p></section>
        <section class="card"><h3>通知連携のモニター</h3>
        <p><a class="btn" href="/operator/notifications/invites">招待を管理する</a></p></section>
        <section class="card"><h3>チャットを許可する</h3>
        <p>${operator() ? "チャットが発行した「通知許可」の1行を、ご自身のLINEから栄一 LINE公式へ一度だけ送ってください。" : "この環境では管理者のLINEが未設定です。"}</p>
        <p>許可した日の翌日 ${esc(cfg.cutoff)} までは同じ許可を使えます。送信先は管理者本人のみです。</p>
        <p class="sub">許可の操作だけでは通知は送られません。</p></section>`));
    } catch { return unavailable(res); }
  });
  router.post("/settings", async (req,res) => {
    const raw = req.body?.dailyLimit;
    const cfg = {cutoff:req.body?.cutoff,dailyLimit:typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : NaN};
    if (!validPolicy(cfg)) return res.status(400).send(show("通知設定を確認","<p>終了時刻と、0以上の送信上限を入力してください。0は独自の日次上限なしです。</p><a href='/operator/notifications'>通知設定へ戻る</a>"));
    try {
      await service.changePolicy(cfg);
      return res.redirect(303,base+"?saved=1");
    } catch { return unavailable(res); }
  });
  return router;
}
module.exports = { createNotificationApi, createNotificationUi };
