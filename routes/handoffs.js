"use strict";

const express = require("express");
const { config, handoffService } = require("../services/handoffService");

const labels = { pending: "未対応", human: "引き継ぎ中", replied: "返信済み", closed: "引き継ぎ終了・AI再開" };
const notice = { pending: "未確認", sent: "送信済み", failed: "送信失敗" };
const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[c]);
const clock = (value) => new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo", dateStyle: "short", timeStyle: "short",
}).format(new Date(Number(value) || 0));
const base = "/operator/handoffs";
const validId = (id) => /^[a-f0-9-]{36}$/i.test(id);
const frame = (title, html) => `<!doctype html><html lang="ja"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<style>body{font:16px system-ui,sans-serif;max-width:720px;margin:1rem auto;padding:0 1rem}
form{margin:1rem 0}li{margin:.7rem 0}article{white-space:pre-wrap;overflow-wrap:anywhere}
textarea{box-sizing:border-box;width:100%;font:inherit}button{padding:.65rem;font:inherit}</style>
<h1>${escape(title)}</h1>${html}</html>`;

function createHandoffRouter(service = handoffService, readConfig = config) {
  const router = express.Router();
  router.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    // Same-origin HTML form POSTs must send a non-null Origin for the guard below.
    // Links to other origins still receive no Referer.
    res.set("Referrer-Policy", "same-origin");
    const settings = readConfig();
    if (!settings) return res.sendStatus(404);
    if (req.method === "POST" && req.get("origin") !== settings.origin) {
      return res.status(403).send(frame("操作を受け付けられませんでした",
        "<p>Chromeのアドレス欄から元の相談リンクを開き直し、もう一度操作してください。</p>"));
    }
    if (req.method === "POST" && !req.is("application/x-www-form-urlencoded")) return res.sendStatus(415);
    next();
  });

  router.get("/", async (req, res, next) => {
    try {
      const rows = (await service.list()).slice().reverse();
      res.send(frame("高村の業務自動化相談", rows.length ? `<ul>${rows.map((r) =>
        `<li><a href="${base}/${encodeURIComponent(r.id)}">${escape(clock(r.openedAt))} の相談</a>
        — ${escape(labels[r.state])}（通知 ${escape(notice[r.notification])}）</li>`
      ).join("")}</ul>` : "<p>相談はまだありません。</p>"));
    } catch (err) { next(err); }
  });

  router.get("/:id", async (req, res, next) => {
    try {
      if (!validId(req.params.id)) return res.sendStatus(404);
      const detail = await service.detail(req.params.id);
      if (!detail) return res.sendStatus(404);
      const { row, items } = detail;
      const url = `${base}/${encodeURIComponent(row.id)}`;
      const who = { user_message: "相談者", ai_reply: "AI", admin_message: "栄一" };
      const thread = items.map((m) => `<p><strong>${who[m.sourceType]}</strong> ${escape(clock(m.timestamp))}</p>
        <article>${escape(m.userMessage || m.aiReply)}</article>`).join("");
      const actions = {
        pending: `<form method="post" action="${url}/claim"><button>引き継ぐ（この相手のAI返信を止める）</button></form>`,
        human: `<form method="post" action="${url}/send"><label>相談者への返信
          <textarea name="message" rows="4" required maxlength="5000">${escape(row.replyDraft)}</textarea></label>
          <button>この相談者にLINE返信する</button></form>
          <form method="post" action="${url}/unclaim">
            <p>この操作では相手にLINEを送りません。次の新着メッセージからAI返信を再開します。</p>
            <button>返信せず引き継ぎを解除する</button>
          </form>`,
        replied: `<form method="post" action="${url}/release"><button>この相手のAI返信を再開する</button></form>`,
      };
      res.send(frame("相談内容", `<p><a href="${base}">相談一覧</a></p>
        <p><strong>${escape(labels[row.state])}</strong>（通知 ${escape(notice[row.notification])}）</p>
        ${row.history === "failed" ? "<p>LINE送信は受理されましたが、手動返信履歴の保存に失敗しました。再送しないでください。</p>" : ""}
        ${thread || "<p>会話履歴が見つかりません。</p>"}${actions[row.state] || ""}`));
    } catch (err) { next(err); }
  });

  router.post("/:id/:verb", async (req, res, next) => {
    try {
      const { id, verb } = req.params;
      if (!validId(id) || !["claim", "send", "release", "unclaim"].includes(verb)) return res.sendStatus(404);
      const result = await service.action(id, verb, req.body?.message);
      if (!result.ok) {
        return res.status(result.code).send(frame("未完了", `<p>${escape(result.message)}</p><a href="${base}/${encodeURIComponent(id)}">相談に戻る</a>`));
      }
      res.redirect(303, `${base}/${encodeURIComponent(id)}`);
    } catch (err) { next(err); }
  });

  router.use((err, req, res, next) => {
    console.error("handoff: management operation failed");
    res.status(503).send(frame("処理未確認", "<p>処理の完了を確認できません。相談一覧で現在の状態を確かめてください。</p>"));
  });

  return router;
}

module.exports = createHandoffRouter();
module.exports.createHandoffRouter = createHandoffRouter;
