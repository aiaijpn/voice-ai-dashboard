"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHmac } = require("node:crypto");
const express = require("express");

const { state } = require("./automation-intake-fixture");
const { createHandoffService, config, handoffService } = require("../services/handoffService");
const { createHandoffRouter } = require("../routes/handoffs");
const basicAuth = require("../middleware/basicAuth");
const { validLineSignature } = require("../middleware/lineWebhookSignature");

const person = "U" + "a".repeat(32);
const other = "U" + "b".repeat(32);
const supervisor = "U" + "c".repeat(32);
const origin = "https://example.test";
const newEvent = (id, extra = {}) => ({
  botId: "bot", userId: person, eventId: id, eventTime: 100,
  text: "見積書をExcelへ転記しています", ...extra,
});

function fixture(options = {}) {
  const rows = [], pushes = [], writes = [], manual = [], replies = [];
  const repo = {
    list: async () => rows.map((x) => ({ ...x })),
    add: async (item) => { const next = { ...item, row: rows.length + 2 }; rows.push(next); return next; },
    update: async (item) => { rows[item.row - 2] = { ...item }; return item; },
  };
  const deps = {
    repo, now: () => 100,
    readConfig: () => ({ operator: supervisor, origin }),
    saveHistory: async (item) => { writes.push(item); return { success: true }; },
    getHistory: async () => ({ success: true, data: { items: [
      { sourceType: "user_message", userMessage: "<script>bad()</script>", timestamp: 100 },
      { sourceType: "ai_reply", aiReply: "業務自動化相談として受け付けました", timestamp: 101 },
    ] } }),
    push: async (to, messages) => { pushes.push({ to, messages }); return { success: true }; },
    reply: async (input) => {
      manual.push(input);
      return options.reply?.(input, manual.length) || { success: true };
    },
    ...options.deps,
  };
  const auto = async (companyId = "takamura_ai") => { replies.push(companyId); return { companyId }; };
  return { rows, pushes, writes, manual, replies, create: () => createHandoffService(deps), auto };
}

test("setting validation and raw webhook signature verification", () => {
  const env = { HANDOFF_ENABLED: "true", LINE_CHANNEL_SECRET: "secret", BASIC_USER: "owner",
    BASIC_PASS: "password", HANDOFF_OPERATOR_LINE_ID: supervisor, RENDER_EXTERNAL_URL: origin };
  assert.deepEqual(config(env), { operator: supervisor, origin });
  assert.equal(config({ ...env, LINE_CHANNEL_SECRET: "" }), null);
  assert.equal(config({ ...env, HANDOFF_OPERATOR_LINE_ID: "someone" }), null);
  assert.equal(config({ ...env, HANDOFF_PUBLIC_URL: "http://example.test" }), null);
  const body = Buffer.from('{"events": []}');
  const signature = createHmac("sha256", "secret").update(body).digest("base64");
  assert.equal(validLineSignature("secret", body, signature), true);
  assert.equal(validLineSignature("secret", Buffer.from('{"events":[]}'), signature), false);
  assert.equal(validLineSignature("secret", body, ""), false);
});

test("full flow: notify once, preserve state on restart, stop AI only for claimed user, send to original recipient", async () => {
  const f = fixture();
  const s = f.create();
  await Promise.all([
    s.inbound(newEvent("first"), f.auto),
    s.inbound(newEvent("follow-up"), f.auto),
    s.inbound(newEvent("first"), f.auto),
  ]);
  assert.equal(f.rows.length, 1);
  assert.equal(f.replies.length, 2);
  assert.equal(f.pushes.length, 1);
  assert.equal(f.pushes[0].to, supervisor);
  assert.doesNotMatch(f.pushes[0].messages[0].text, /見積書/);
  const id = f.rows[0].id;

  const rebooted = f.create();
  assert.deepEqual(await rebooted.action(id, "claim"), { ok: true });
  assert.equal(f.rows[0].state, "human");
  await rebooted.inbound(newEvent("human"), () => assert.fail("AI should not reply"));
  await rebooted.inbound(newEvent("other", { userId: other }), () => f.auto("ikeda_law"));
  assert.equal(f.replies.at(-1), "ikeda_law");
  assert.equal(f.writes[0].companyId, "takamura_ai");
  assert.equal(f.pushes.length, 1);
  assert.deepEqual(await rebooted.action(id, "send", "栄一です。確認しました。"), { ok: true });
  assert.equal(f.manual[0].userId, person);
  assert.equal(f.manual[0].companyId, "takamura_ai");
  assert.equal(f.manual[0].mirror, false);
  assert.equal(f.rows[0].state, "replied");
  assert.equal((await rebooted.action(id, "send", "栄一です。確認しました。")).code, 409);
  assert.equal(f.manual.length, 1);
  await rebooted.inbound(newEvent("after-reply"), () => assert.fail("Handoff should still be active"));
  assert.equal(f.rows[0].state, "human");
  assert.equal(f.pushes.length, 1);
});

test("uncertain send can be deliberately retried with same key, not new wording", async () => {
  const f = fixture({ reply: (_, n) => n === 1 ? { success: false } : { success: true } });
  const s = f.create();
  await s.inbound(newEvent("first"), f.auto);
  const id = f.rows[0].id;
  await s.action(id, "claim");
  assert.equal((await s.action(id, "send", "一通目")).code, 502);
  assert.equal(f.rows[0].state, "human");
  assert.equal((await s.action(id, "send", "別の文")).code, 409);
  assert.deepEqual(await s.action(id, "send", "一通目"), { ok: true });
  assert.equal(f.manual[0].retryKey, f.manual[1].retryKey);
});

test("LINE accepted but history error is visible without sending again", async () => {
  const f = fixture({ reply: () => ({ success: false, data: { delivered: true } }) });
  const s = f.create();
  await s.inbound(newEvent("first"), f.auto);
  const id = f.rows[0].id;
  await s.action(id, "claim");
  assert.deepEqual(await s.action(id, "send", "返信本文"), { ok: true });
  assert.equal(f.rows[0].state, "replied");
  assert.equal(f.rows[0].history, "failed");
  assert.equal((await s.action(id, "send", "返信本文")).code, 409);
});

test("failed first notification stays visible without automatic resend", async () => {
  const f = fixture({ deps: { push: async () => ({ success: false }) } });
  const s = f.create();
  await s.inbound(newEvent("first"), f.auto);
  await s.inbound(newEvent("same-ticket"), f.auto);
  assert.equal(f.rows.length, 1);
  assert.equal(f.rows[0].notification, "failed");
});

test("non-Takamura, supervisor, and disabled feature do not notify", async () => {
  const f = fixture();
  await f.create().inbound(newEvent("ish", { userId: other }), () => f.auto("ikeda_law"));
  await f.create().inbound(newEvent("mine", { userId: supervisor }), f.auto);
  const disabled = fixture({ deps: { readConfig: () => null } });
  await disabled.create().inbound(newEvent("off"), disabled.auto);
  assert.equal(f.pushes.length, 0);
  assert.equal(disabled.replies.length, 1);
  assert.equal(disabled.rows.length, 0);
});

test("management UI requires credentials, escapes conversation text, and rejects cross-origin changes", async (t) => {
  const f = fixture();
  const s = f.create();
  await s.inbound(newEvent("first"), f.auto);
  const id = f.rows[0].id;
  process.env.BASIC_USER = "fixture-user";
  process.env.BASIC_PASS = "fixture-pass";
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use("/operator/handoffs", basicAuth, createHandoffRouter(s, () => ({ origin })));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); });
  const url = `http://127.0.0.1:${server.address().port}/operator/handoffs/${id}`;
  const Authorization = "Basic " + Buffer.from("fixture-user:fixture-pass").toString("base64");
  assert.equal((await fetch(url)).status, 401);
  const pageResponse = await fetch(url, { headers: { Authorization } });
  // no-referrer makes a Chromium HTML form submit with Origin: null.
  assert.equal(pageResponse.headers.get("referrer-policy"), "same-origin");
  const page = await pageResponse.text();
  assert.match(page, /&lt;script&gt;/);
  assert.doesNotMatch(page, /<script>/);
  const send = (route, from, body = "") => fetch(url + "/" + route, {
    method: "POST", redirect: "manual",
    headers: { Authorization, Origin: from, "Content-Type": "application/x-www-form-urlencoded" }, body,
  });
  assert.equal((await send("claim", "https://unrelated.test")).status, 403);
  const blocked = await send("claim", "null");
  assert.equal(blocked.status, 403);
  assert.match(await blocked.text(), /Chromeのアドレス欄から/);
  assert.equal(f.rows[0].state, "pending");
  assert.equal((await send("claim", origin)).status, 303);
  assert.equal((await send("send", origin, "message=fixture-reply&userId=" + other)).status, 303);
  assert.equal(f.manual[0].userId, person);
});

test("signed application webhook reaches the existing automated reply then hands off", async (t) => {
  const f = fixture();
  const original = handoffService.inbound;
  const oldSecret = process.env.LINE_CHANNEL_SECRET;
  process.env.LINE_CHANNEL_SECRET = "webhook-fixture-secret";
  handoffService.inbound = f.create().inbound;
  t.after(() => {
    handoffService.inbound = original;
    if (oldSecret === undefined) delete process.env.LINE_CHANNEL_SECRET;
    else process.env.LINE_CHANNEL_SECRET = oldSecret;
  });

  const app = require("../server");
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); });
  const payload = JSON.stringify({ events: [{
    type: "message", replyToken: "fixture-only", webhookEventId: "event-real-route", timestamp: 100,
    source: { type: "user", userId: person },
    message: { id: "message-real-route", type: "text", text: "請求書をExcelに手入力しています" },
  }] });
  const signature = createHmac("sha256", process.env.LINE_CHANNEL_SECRET).update(payload).digest("base64");
  const request = (sig) => fetch(`http://127.0.0.1:${server.address().port}/webhook`, {
    method: "POST", headers: { "content-type": "application/json", "x-line-signature": sig }, body: payload,
  });
  assert.equal((await request("not-signed")).status, 401);
  assert.equal(f.rows.length, 0);
  assert.equal((await request(signature)).status, 200);
  for (let i = 0; !f.pushes.length && i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.match(state.line.at(-1).messages[0].text, /高村の業務自動化相談/);
  assert.equal(f.rows[0].userId, person);
  assert.equal(f.pushes[0].to, supervisor);
});

test("flyer choices get a fixed receipt, including while the human owns the same conversation", async (t) => {
  const { handleEvent } = require("../line/handler");
  const { readOfferChoice } = require("../services/offerReceiptService");
  const f = fixture();
  const prior = handoffService.inbound;
  handoffService.inbound = f.create().inbound;
  t.after(() => { handoffService.inbound = prior; });
  state.line.length = 0;
  state.saved.length = 0;
  state.read.length = 0;
  const received = (id, text) => handleEvent({
    type: "message", replyToken: id, webhookEventId: id, timestamp: 100,
    source: { type: "user", userId: person }, message: { type: "text", text, markAsReadToken: `read-${id}` },
  });

  for (const [id, choice, raw] of [["select1", "①", "1"], ["select2", "②", "２です"], ["select3", "③", "③をお願いします"]]) {
    await received(id, raw);
    assert.match(state.line.at(-1).messages[0].text, new RegExp(`${choice}のご希望を受け付けました`));
    if (id === "select1") {
      assert.equal(f.rows[0].state, "pending");
      assert.equal(f.pushes.length, 1);
      assert.equal(f.pushes[0].to, supervisor);
      const admin = f.create();
      await admin.action(f.rows[0].id, "claim");
      await admin.action(f.rows[0].id, "send", "高村からの手動返信");
      assert.equal(f.rows[0].state, "replied");
    } else {
      assert.equal(f.rows[0].state, "human");
      assert.equal(f.writes.at(-1).userMessage, raw);
    }
  }
  assert.equal(f.pushes.length, 1);
  assert.equal(state.line.length, 3);
  assert.equal(state.saved.filter((row) => row.sourceType === "user_message").length, 1);
  assert.deepEqual(state.saved.filter((row) => row.sourceType === "ai_reply").map((r) => r.companyId), [
    "takamura_ai", "takamura_ai", "takamura_ai",
  ]);
  assert.equal(readOfferChoice("1"), "①");
  assert.equal(readOfferChoice("①と②を比較したい"), null);

  await received("ordinary", "その後どうなりましたか？");
  assert.equal(state.line.length, 3);
  assert.deepEqual(state.read, ["read-select1", "read-select2", "read-select3"]);
  assert.equal(f.writes.at(-1).userMessage, "その後どうなりましたか？");
});

test("offer choice accepts all nine digit forms and does not accept arbitrary numbers", () => {
  const { readOfferChoice } = require("../services/offerReceiptService");
  for (const [index, forms] of ["①1１", "②2２", "③3３"].entries()) {
    for (const token of forms) {
      assert.equal(readOfferChoice(token), ["①", "②", "③"][index]);
    }
  }
  assert.equal(readOfferChoice("2番で"), "②");
  assert.equal(readOfferChoice("２番を希望します。"), "②");
  for (const token of ["0", "4", "34", "１２", "2件あります", "予定は1です", "①②"]) {
    assert.equal(readOfferChoice(token), null);
  }
});

test("typed number still selects the existing numbered company menu when one is pending", async (t) => {
  const { handleEvent } = require("../line/handler");
  const { setPendingThemeConfirm, getCommandState } = require("../services/commandStateService");
  const f = fixture();
  const original = handoffService.inbound;
  handoffService.inbound = f.create().inbound;
  t.after(() => { handoffService.inbound = original; });
  state.line.length = 0;
  state.saved.length = 0;
  const botId = process.env.BOT_ID || "voice-ai-dashboard";
  await setPendingThemeConfirm({ botId, userId: other, pendingThemeConfirm: {
    candidates: [{ companyId: "ikeda_law", displayName: "池田法律相談" }],
  } });
  await handleEvent({
    type: "message", replyToken: "legacy-menu", webhookEventId: "legacy-menu", timestamp: 100,
    source: { type: "user", userId: other }, message: { type: "text", text: "１" },
  });
  assert.match(state.line.at(-1).messages[0].text, /池田法律相談.*固定しました/);
  assert.equal((await getCommandState({ botId, userId: other })).data.currentTheme, "ikeda_law");
  assert.equal(f.pushes.length, 0);
});

test("offer receipt does not mark an unsuccessful reply as read", async () => {
  const { sendOfferReceipt } = require("../services/offerReceiptService");
  const replies = [], read = [];
  const input = { choice: "②", text: "2", botId: "bot", userId: person,
    replyToken: "receipt-fixture", markAsReadToken: "read-fixture" };
  await sendOfferReceipt(input, {
    save: async (row) => { replies.push(row); return { success: true }; },
    reply: async () => ({ success: false }),
    markRead: async (token) => { read.push(token); },
  });
  assert.deepEqual(read, []);
  assert.deepEqual(replies.map((r) => r.sourceType), ["user_message"]);
});
