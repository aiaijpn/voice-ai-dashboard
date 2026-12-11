"use strict";

const express = require("express");
const origin = require("../middleware/operatorOrigin");
const { contacts, keyOf } = require("../repositories/operatorContacts");
const { history, matches } = require("../services/operatorHistoryService");
const { peek } = require("../repositories/handoffRepository");
const { config } = require("../services/handoffService");
const { esc, frame, field, pill, clock, conversation } = require("../views/operator");

const base = "/operator/conversations";
const pageSize = 25;
const threadSize = 40;
const validId = (id) => typeof id === "string" && /^[0-9a-f]{64}$/.test(id);
const toPage = (value) => (typeof value === "string" && /^[1-9][0-9]{0,6}$/.test(value)) ? Number(value) : 1;
const excerpt = (text) => {
  const compact = Array.from(text.trim().replace(/\s+/gu, " "));
  return compact.length > 76 ? compact.slice(0, 76).join("") + "…" : compact.join("");
};
const initials = (thread) => "ID末尾 " + thread.userId.slice(-6);
const cardName = (alias) => alias || "名前未登録";
const hint = (str) => `<p class="hint">${esc(str)}</p>`;
const back = '<p><a class="btn" href="/operator/conversations">会話履歴一覧へ</a></p>';
const page = (res, title, body, status = 200) => res.status(status).send(frame(title, body, "history"));
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req,res)).catch(next);
const getHandoffs = () => config() ? peek() : Promise.resolve([]);

function createOperatorHistoryRouter({ conversations = history, book = contacts, handoffs = getHandoffs } = {}) {
  const router = express.Router();
  router.use(origin);
  const readMeta = async () => {
    const [aliases, consultations] = await Promise.allSettled([book.list(), handoffs()]);
    return {
      aliasAvailable: aliases.status === "fulfilled",
      consultationAvailable: consultations.status === "fulfilled",
      names: new Map((aliases.value || []).map((r) => [keyOf(r),r.alias])),
      consultations: new Set((consultations.value || []).map(keyOf)),
    };
  };
  const state = (meta, r) => !meta.consultationAvailable ? "相談状況未確認" :
    meta.consultations.has(keyOf(r)) ? "相談あり" : "相談登録なし";

  const list = wrap(async (req, res) => {
    const q = typeof req.body?.q === "string" ? req.body.q.trim().slice(0, 120) : "";
    const [threads, meta] = await Promise.all([conversations.list(), readMeta()]);
    const results = threads.filter((r) => matches(r, meta.names.get(keyOf(r)), q));
    const totalPages = Math.max(1, Math.ceil(results.length / pageSize));
    const current = Math.min(toPage(req.body?.page ?? req.query?.page), totalPages);
    const segment = results.slice((current-1)*pageSize, current*pageSize);
    const nav = (target, label) => q ?
      `<form method="post" action="${base}"><input type="hidden" name="q" value="${esc(q)}"><button name="page" value="${target}">${label}</button></form>` :
      `<a class="btn" href="${base}?page=${target}">${label}</a>`;
    const cards = segment.map((r) => `<a class="card history-link" href="${base}/${r.id}">
      <div class="history-line"><strong>${esc(cardName(meta.names.get(keyOf(r))))}</strong><small>${esc(clock(r.latest.timestamp))}</small></div>
      <div class="history-meta"><small>${esc(initials(r))}</small> ${pill(state(meta,r))}</div>
      <p class="excerpt">${esc(excerpt(r.latest.text))} <span aria-hidden="true">›</span></p></a>`).join("");
    return page(res, "ユーザー別会話履歴", `<h2>ユーザー別会話履歴</h2><p class="sub">相談登録の有無にかかわらず、保存済みのやりとりを相手ごとに表示します。</p>
      <form class="card" method="post" action="${base}"><label class="label">名前・ID末尾・会話の言葉で検索<input type="search" name="q" maxlength="120" value="${esc(q)}"></label>
      <button type="submit">検索する</button> ${q ? `<a href="${base}">絞り込みを解除</a>` : ""}</form>
      ${meta.aliasAvailable ? "" : hint("宛先帳を読み込めなかったため、ID末尾で表示しています。")}
      <p class="sub">${results.length}人 ／ 最終やりとりが新しい順</p>
      ${cards || hint(q ? "条件に合う会話はありません。" : "保存済みの会話はまだありません。")}
      ${totalPages > 1 ? `<nav class="pager" aria-label="一覧のページ">${current > 1 ? nav(current-1,"前のページ") : "<span></span>"}<span>${current} / ${totalPages}</span>${current < totalPages ? nav(current+1,"次のページ") : "<span></span>"}</nav>` : ""}`);
  });
  router.get("/", list);
  router.post("/", list);

  router.get("/:id", wrap(async (req, res) => {
    const { id } = req.params;
    if (!validId(id)) return page(res, "会話が見つかりません", back, 404);
    const [r, meta] = await Promise.all([conversations.find(id), readMeta()]);
    if (!r) return page(res, "会話が見つかりません", hint("会話履歴一覧から開き直してください。") + back, 404);
    const alias = meta.names.get(keyOf(r));
    const totalPages = Math.max(1, Math.ceil(r.items.length / threadSize));
    const current = Math.min(toPage(req.query.page), totalPages);
    const end = r.items.length - (current-1)*threadSize;
    const start = Math.max(0,end-threadSize);
    return page(res, "会話詳細", `${back}<h2>${esc(cardName(alias))}</h2><p class="sub">${esc(initials(r))} ${pill(state(meta,r))}</p>
      ${req.query.saved === "1" ? '<p role="status" class="status">宛先帳に保存しました。</p>' : ""}
      <section class="card lead"><details${req.query.name === "1" && meta.aliasAvailable ? " open" : ""}><summary>${alias ? "宛先帳の名前を変更" : "この人を宛先帳に登録"}</summary>
      ${meta.aliasAvailable ? `<form method="post" action="${base}/${id}/contact">${field("呼び名", "alias", alias, 80)}
      <p class="sub">管理用の呼び名です。相手にLINEは送りません。</p><button class="primary">宛先帳に保存</button></form>`
      : hint("宛先帳を読み込めません。時間をおいて開き直してください。")}</details></section>
      <h3>会話履歴</h3><p class="sub">${r.items.length}件中 ${start+1}〜${end}件</p>
      <section class="card">${conversation(r.items.slice(start,end), "相手")}</section>
      ${totalPages > 1 ? `<nav class="pager" aria-label="会話のページ">${current < totalPages ? `<a class="btn" href="${base}/${id}?page=${current+1}">古いやりとり</a>` : "<span></span>"}${current > 1 ? `<a class="btn" href="${base}/${id}?page=${current-1}">新しいやりとり</a>` : ""}</nav>` : ""}`);
  }));

  router.post("/:id/contact", wrap(async (req, res) => {
    const { id } = req.params;
    if (!validId(id)) return page(res, "会話が見つかりません", back, 404);
    const alias = typeof req.body?.alias === "string" ? req.body.alias.trim() : "";
    if (!alias || alias.length > 80) return page(res, "名前を確認", hint("呼び名を1〜80文字で入力してください。") +
      `<a class="btn" href="${base}/${id}?name=1">会話詳細に戻る</a>`, 400);
    const r = await conversations.find(id);
    if (!r) return page(res, "会話が見つかりません", back, 404);
    await book.save({ botId: r.botId, userId: r.userId, alias });
    return res.redirect(303, base + "/" + id + "?saved=1");
  }));

  router.use((err, req, res, next) => {
    console.error("operator history: operation could not be confirmed");
    return page(res, "処理を確認", hint("会話履歴の読み込み、または宛先帳の保存を確認できませんでした。") + back, 503);
  });
  return router;
}
module.exports = createOperatorHistoryRouter();
module.exports.createOperatorHistoryRouter = createOperatorHistoryRouter;
