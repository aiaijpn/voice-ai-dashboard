"use strict";

const express = require("express");
const { randomUUID } = require("node:crypto");
const { sendOperatorMessage } = require("../services/operatorSendService");
const lineSender = require("../modules/lineSender");
const { config: handoffConfig, handoffService } = require("../services/handoffService");
const { getProfile, saveProfile } = require("../services/operatorProfileService");
const { contacts, validContact, keyOf } = require("../repositories/operatorContacts");
const origin = require("../middleware/operatorOrigin");
const { esc, frame, field, message, contactLabel, pill, tones } = require("../views/operator");

const base = "/operator";
const clean = (value) => typeof value === "string" ? value.trim() : "";
const pair = (value) => ({ botId: clean(value?.botId), userId: clean(value?.userId) });
const text = (value) => clean(value?.message);
const validMessage = (value) => value.length > 0 && value.length <= 5000;
const maxRecipients = 20;
const expiry = 10 * 60 * 1000;
const back = '<a class="btn" href="/operator/messages">メッセージ画面へ</a>';
const route = (fn) => (req, res, next) => Promise.resolve(fn(req,res)).catch(next);
const page = (res, title, body, status = 200) => res.status(status).send(frame(title, body, "message"));
const alert = (s) => `<p role="status" class="status">${esc(s)}</p>`;
const contactFields = (r = {}) => field("Bot ID", "botId", r.botId) + field("LINEユーザーID", "userId", r.userId, 33);
const lookupScript = `<script>
const search = document.getElementById("contact-search"), choices = [...document.querySelectorAll(".choice")];
const count = document.getElementById("contact-count");
function showContacts() {
  const term = search.value.trim().toLocaleLowerCase();
  for (const row of choices) row.hidden = !row.firstElementChild.checked && !row.textContent.toLocaleLowerCase().includes(term);
  count.textContent = choices.filter(row => row.firstElementChild.checked).length + "名を選択中";
}
search.addEventListener("input", showContacts);
document.getElementById("selected-form").addEventListener("change", showContacts);
</script>`;

function createOperatorRouter({
  book = contacts, handoffs = handoffService, readHandoffConfig = handoffConfig,
  readProfile = getProfile, send = sendOperatorMessage, broadcast = lineSender.sendBroadcast, now = Date.now,
} = {}) {
  const router = express.Router();
  const pending = new Map();
  router.use(origin);

  router.post("/start-page", (req, res) => {
    const page = req.body?.page;
    if (!["line", "action"].includes(page)) return res.sendStatus(400);
    res.cookie("operator_start_page", page, {
      path: "/operator", sameSite: "lax", httpOnly: true,
      secure: req.secure || req.get("origin")?.startsWith("https://"), maxAge: 365 * 24 * 60 * 60 * 1000,
    });
    return res.redirect(303, page === "action" ? "/operator/action/" : "/operator?view=line");
  });

  router.get("/", (req, res) => {
    const useAction = /(?:^|;\s*)operator_start_page=action(?:;|$)/.test(req.get("cookie") || "");
    if (req.query.view !== "line" && useAction) return res.redirect("/operator/action/");
    const tone = tones[globalThis.OPERATOR_AI_TONE] || tones.polite;
    res.send(frame("相談対応", `<h2>相談対応</h2><p class="sub">まず、届いた相談と対応状況を確認。</p>
    <section class="card lead"><small>受付・引き継ぎ</small><h3>業務自動化相談の対応一覧</h3>
    <p class="sub">相談を確認し、担当者対応やAIへの切り替えを管理します。</p>
    ${readHandoffConfig() ? '<a class="btn primary wide" href="/operator/handoffs">業務自動化相談の対応一覧 <span aria-hidden="true">›</span></a>' : '<p class="hint">相談対応一覧は未設定です。</p>'}</section>
    <section class="card short"><div><h3>ユーザー別会話履歴</h3><p class="sub">相談登録のない相手も、やりとりから探す</p></div><a class="btn" href="/operator/conversations">履歴を見る ›</a></section>
    <section class="card short"><div><h3>個別・選択送信</h3><p class="sub">宛先を名前で選ぶ</p></div><a class="btn" href="/operator/messages">送信画面へ ›</a></section>
    <section class="card short"><div><h3>AIの口調</h3>${pill(tone)}</div><a class="btn" href="/operator/settings">設定を見る ›</a></section>`, "home"));
  });

  router.get("/settings", (req, res) => {
    const current = globalThis.OPERATOR_AI_TONE || "polite";
    const profile = readProfile();
    res.send(frame("設定", `<h2>設定</h2><section class="card"><h3>AIの口調</h3>
      <form method="post" action="/operator/tone"><label class="label">口調<select name="tone">${Object.entries(tones).map(([id,label]) =>
        `<option value="${id}"${id === current ? " selected" : ""}>${label}</option>`).join("")}</select></label>
      <button type="submit">口調を変更</button></form></section>
      <section class="card"><h3>オペレータープロフィール</h3><form id="profile">
      <label class="label">AIが参照するプロフィール・方針<textarea id="profile-text" rows="8">${esc(profile.profile_text)}</textarea></label>
      <button type="submit">プロフィール保存</button><p id="profile-status" role="status">${esc(profile.updated_at ? "最終更新 " + profile.updated_at : "")}</p></form></section>
      <section class="card"><h3>起動時の画面</h3>
      <form method="post" action="/operator/start-page"><button name="page" value="line">LINE管理を最初に開く</button></form></section>
      <section class="card"><a class="btn" href="/operator/notifications">自分宛て通知の使い方</a></section>
      <section class="card"><details><summary>開発情報</summary><p>ADR-013C · routes/operatorPanel.js</p></details></section>
      <script>document.getElementById("profile").addEventListener("submit", async (e) => {
        e.preventDefault();
        const status=document.getElementById("profile-status"), button=e.currentTarget.querySelector("button");
        button.disabled=true; status.textContent="保存中…";
        try { const r=await fetch("/operator/profile",{method:"POST",headers:{"Content-Type":"application/json"},
          body:JSON.stringify({profile_text:document.getElementById("profile-text").value})});
          if(!r.ok) throw Error(); status.textContent="保存しました。";
        } catch { status.textContent="保存を確認できませんでした。"; } finally { button.disabled=false; }
      });</script>`, "settings"));
  });
  router.post("/profile", (req, res) => {
    if (typeof req.body?.profile_text !== "string") return res.sendStatus(400);
    res.json(saveProfile(req.body.profile_text));
  });
  router.post("/tone", (req, res) => {
    const tone = clean(req.body?.tone);
    if (!Object.hasOwn(tones, tone)) return res.sendStatus(400);
    globalThis.OPERATOR_AI_TONE = tone;
    res.redirect(303, base + "/settings");
  });

  router.get("/messages", route(async (req, res) => {
    const rows = await book.list().catch(() => null);
    const source = req.query.handoff;
    let target;
    if (source !== undefined) {
      if (!readHandoffConfig() || typeof source !== "string" || !/^[0-9a-f-]{36}$/i.test(source)) return res.sendStatus(404);
      target = (await handoffs.list()).find((r) => r.id === source);
      if (!target || !validContact(target)) return res.sendStatus(404);
    }
    const available = rows?.slice().sort((a,b) => a.alias.localeCompare(b.alias, "ja")) || [];
    const selected = available.find((r) => target && keyOf(r) === keyOf(target));
    const edit = available.find((r) => keyOf(r) === req.query.edit);

    const choice = (r) => `<label class="choice"><input type="checkbox" name="recipient" value="${esc(keyOf(r))}"${r === selected ? " checked" : ""}>
      <span>${esc(r.alias)}<small>${esc(r.botId)} · …${esc(r.userId.slice(-6))}</small></span></label>`;
    return page(res, "メッセージ", `<style>.choice[hidden]{display:none}</style><h2>メッセージ</h2>
      ${req.query.saved === "1" ? alert("宛先帳に保存しました。") : ""}
      ${target ? alert("相談者の宛先をセットしました。引き継ぎ中の正式な返信には相談詳細の返信欄を使ってください。") : ""}
      <section class="card lead"><h3>宛先を名前で選ぶ</h3><p class="sub">1人なら個別送信。複数なら選択した人それぞれに送ります。</p>
      ${available.length ? `<label class="label">名前・Bot ID・ID末尾で検索<input id="contact-search" type="search"></label>
      <form id="selected-form" method="post" action="/operator/selected"><p id="contact-count" class="sub" aria-live="polite">${selected ? 1 : 0}名を選択中</p>
      <div class="choices">${available.map(choice).join("")}</div>${message()}<button class="primary">送信内容を確認</button></form>${lookupScript}` :
      `<p class="sub">${rows ? "まだ宛先が登録されていません。下の宛先帳から名前を付けてください。" : "宛先帳を読み込めません。時間をおいて開き直してください。"}</p>`}</section>
      <section class="card" id="address-book"><details${target || edit ? " open" : ""}><summary>宛先帳に名前を登録・変更</summary>
      <p class="sub">管理用の呼び名です。相手には送信されません。同じBot IDとユーザーIDで登録すると名前を更新します。</p>
      <form method="post" action="/operator/contacts">${contactFields(edit || target)}${field("呼び名", "alias", (edit || selected)?.alias, 80)}
      <input type="hidden" name="source" value="${esc(target?.id)}"><button>宛先帳に保存</button></form>
      ${available.length ? '<ul class="contacts-list">' + available.map((r) =>
        '<li><a href="/operator/messages?edit=' + encodeURIComponent(keyOf(r)) + '#address-book">' + esc(contactLabel(r)) + ' の名前を編集</a></li>').join("") + "</ul>" : ""}</details></section>
      <section class="card"><details${target && !selected ? " open" : ""}><summary>LINE IDを入力して個別送信</summary>
      <form method="post" action="/operator/send">${contactFields(target)}${message()}<button>送信内容を確認</button></form></details></section>
      <section class="card warning"><details><summary>全員配信（Broadcast）</summary><p class="sub">選択送信とは別です。個別の会話履歴には保存されません。</p>
      <form method="post" action="/operator/broadcast">${message()}<button>全員配信の内容を確認</button></form></details></section>`);
  }));

  router.post("/contacts", route(async (req, res) => {
    const who = pair(req.body);
    const alias = clean(req.body?.alias);
    if (!validContact(who) || !alias || alias.length > 80) return page(res, "入力を確認", alert("Bot ID、LINEユーザーID、呼び名を確認してください。") + back, 400);
    await book.save({ ...who, alias });
    const source = clean(req.body?.source);
    return res.redirect(303, base + "/messages?saved=1" + (/^[0-9a-f-]{36}$/i.test(source) ? "&handoff=" + encodeURIComponent(source) : ""));
  }));

  function confirm(req, res, mode, targets) {
    const value = text(req.body);
    if (!validMessage(value)) return page(res, "入力を確認", alert("メッセージを1〜5000文字で入力してください。") + back, 400);
    for (const [id, entry] of pending) if (entry.until <= now()) pending.delete(id);
    if (pending.size >= 200) return page(res, "送信確認", alert("確認画面が多すぎます。時間をおいてやり直してください。") + back, 429);
    const id = randomUUID();
    pending.set(id, { until: now() + expiry, mode, targets, value });
    const label = mode === "all" ? "全員配信" : "送信先 " + targets.length + "名";
    return page(res, "送信確認", `<h2>送信確認</h2><section class="card ${mode === "all" ? "warning" : "lead"}">
      <h3>${label}</h3>${mode === "all" ? "<p>LINE公式の全員配信です。</p>" :
        "<ul>" + targets.map((r) => "<li>" + esc(contactLabel(r)) + "</li>").join("") + "</ul>"}
      <h3>メッセージ</h3><pre>${esc(value)}</pre><form method="post" action="/operator/confirm">
      <input type="hidden" name="id" value="${id}"><button class="primary">${mode === "all" ? "全員に配信する" : targets.length + "名に送信する"}</button></form>
      <p><a href="/operator/messages">送信せず戻る</a></p></section>`);
  }

  router.post("/send", route(async (req, res) => {
    const who = pair(req.body);
    if (!validContact(who)) return page(res, "入力を確認", alert("Bot IDとLINEユーザーIDを確認してください。") + back, 400);
    const rows = await book.list().catch(() => []);
    return confirm(req, res, "direct", [rows.find((r) => keyOf(r) === keyOf(who)) || who]);
  }));
  router.post("/selected", route(async (req, res) => {
    const raw = req.body?.recipient;
    const ids = [...new Set(Array.isArray(raw) ? raw : typeof raw === "string" ? [raw] : [])];
    if (!ids.length || ids.length > maxRecipients || ids.some((id) => typeof id !== "string")) return page(res, "送信先を確認", alert("宛先を1〜20名選んでください。") + back, 400);
    const byId = new Map((await book.list()).map((r) => [keyOf(r),r]));
    const targets = ids.map((id) => byId.get(id));
    if (targets.some((r) => !r || !validContact(r))) return page(res, "送信先を確認", alert("登録済みの宛先を選び直してください。") + back, 400);
    if (new Set(targets.map((r) => r.userId.toLowerCase())).size !== targets.length) return page(res, "送信先を確認", alert("同じLINEユーザーが含まれています。どちらか一方を選んでください。") + back, 400);
    return confirm(req, res, "direct", targets);
  }));
  router.post("/broadcast", (req, res) => confirm(req, res, "all", []));
  router.post("/confirm", route(async (req, res) => {
    const id = clean(req.body?.id);
    const job = pending.get(id);
    pending.delete(id);
    if (!job || job.until <= now()) return page(res, "送信確認", alert("確認画面が期限切れか、すでに実行されています。結果が不明な場合は再送せず、履歴を確認してください。") + back, 409);
    if (job.mode === "all") {
      const result = await broadcast([{type:"text", text:job.value}]).catch(() => null);
      return page(res, "配信結果", alert(result?.success ? "全員配信をLINEが受け付けました。" :
        "全員配信の受付を確認できません。再送する前に配信状況を確認してください。") + back, result?.success ? 200 : 502);
    }
    const reports = [];
    for (const r of job.targets) {
      const result = await send({ botId: r.botId, userId: r.userId, message: job.value, retryKey: randomUUID() }).catch(() => null);
      const label = result?.success ? "LINE受付済み" : result?.data?.delivered ?
        "LINE受付済み・履歴保存に失敗（再送不要）" : "LINE受付を確認できません（再送前に要確認）";
      reports.push({ who: contactLabel(r), label, ok: Boolean(result?.success) });
    }
    return page(res, "送信結果", `<h2>送信結果</h2><p>受付・履歴保存を確認 ${reports.filter((r) => r.ok).length} / ${reports.length}名</p>
    <ul>${reports.map((r) => `<li>${esc(r.who)} — ${esc(r.label)}</li>`).join("")}</ul>${back}`);
  }));

  router.use((err, req, res, next) => {
    console.error("operator: operation could not be confirmed");
    page(res, "処理を確認", alert("操作の完了を確認できませんでした。保存・送信済みか確認してからやり直してください。") + back, 503);
  });
  return router;
}
module.exports = createOperatorRouter();
module.exports.createOperatorRouter = createOperatorRouter;
