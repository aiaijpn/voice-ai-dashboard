"use strict";

const assert = require("node:assert/strict");
const { createHmac } = require("node:crypto");
const { test } = require("node:test");

const { state } = require("./automation-intake-fixture");
delete process.env.STARTUP_CONVERSATION_ENGINE;
const { createLineIngress } = require("../middleware/lineIngress");
const { createWindowBudget } = require("../utils/windowBudget");
const { createHandoffService, handoffService } = require("../services/handoffService");
const { setCurrentEngine, getCommandState } = require("../services/commandStateService");

const user = "U" + "a".repeat(32);
const other = "U" + "b".repeat(32);
const operator = "U" + "c".repeat(32);
const botId = process.env.BOT_ID || "voice-ai-dashboard";
const secret = "offline-v53-fixture";
const event = (id, userId = user, text = "＊状態", type = "user") => ({
  type: "message", mode: "active", webhookEventId: id, replyToken: id, timestamp: Date.now(),
  source: { type, userId }, message: { type: "text", text },
});

test("ingress enforces per-user, total and concurrent limits and deduplicates accepted events", () => {
  let time = 1;
  const ingress = createLineIngress({ now: () => time, perUser: 1, total: 2, concurrency: 1 });
  assert.equal(ingress.admit(event("first")), true);
  assert.equal(ingress.admit(event("second", other)), false);
  ingress.finish();
  assert.equal(ingress.admit(event("first")), false);
  assert.equal(ingress.admit(event("another")), false);
  assert.equal(ingress.admit(event("second", other)), true);
  ingress.finish();
  assert.equal(ingress.admit(event("third", operator)), false);
  time += 60_001;
  assert.equal(ingress.admit(event("first")), false);
  assert.equal(ingress.admit(event("third", operator)), true);
  ingress.finish();
});

test("HTTP webhook requires configured signatures and gives engine control only to the verified direct operator", async t => {
  const isolate = { ...process.env };
  const original = handoffService.inbound;
  handoffService.inbound = async (_input, reply) => reply();
  t.after(() => {
    handoffService.inbound = original;
    for (const key of ["LINE_CHANNEL_SECRET", "HANDOFF_OPERATOR_LINE_ID"]) {
      if (isolate[key] === undefined) delete process.env[key];
      else process.env[key] = isolate[key];
    }
  });
  process.env.HANDOFF_OPERATOR_LINE_ID = operator;
  const app = require("../server");
  const http = app.listen(0, "127.0.0.1");
  await new Promise(resolve => http.once("listening", resolve));
  t.after(() => { http.closeAllConnections(); return new Promise(resolve => http.close(resolve)); });
  async function send(events, signature = "valid") {
    const body = JSON.stringify({ events });
    const headers = { "content-type": "application/json" };
    if (signature) headers["x-line-signature"] = signature === "valid"
      ? createHmac("sha256", secret).update(body).digest("base64") : signature;
    const response = await fetch(`http://127.0.0.1:${http.address().port}/webhook`, { method: "POST", headers, body });
    return response.status;
  }
  async function reply(id) {
    for (let i = 0; i < 100; i++) {
      const found = state.line.find(row => row.token === id);
      if (found) return found.messages[0].text;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.fail("No reply: " + id);
  }

  delete process.env.LINE_CHANNEL_SECRET;
  assert.equal(await send([event("absent-secret")]), 401);
  process.env.LINE_CHANNEL_SECRET = secret;
  assert.equal(await send([event("absent-header")], ""), 401);
  assert.equal(await send([event("invalid")], "invalid"), 401);
  assert.equal(await send([]), 200);
  assert.equal(state.line.length, 0);

  await setCurrentEngine({ botId, userId: user, engine: "v35" });
  assert.equal(await send([event("state")]), 200);
  assert.match(await reply("state"), /エンジン: V53/);
  await send([event("switch", user, "＊V51")]);
  assert.match(await reply("switch"), /管理者のみ/);
  assert.equal((await getCommandState({ botId, userId: user })).data.currentEngine, "v35");
  await send([event("out-of-scope", user, "今日の天気は？")]);
  assert.match(await reply("out-of-scope"), /業務改善と関連がありますか/);
  assert.equal(state.ai.at(-1).textFormat.name, "v52_work_scope");
  await send([event("group", operator, "＊V51", "group")]);
  assert.match(await reply("group"), /管理者のみ/);
  await send([event("operator", operator, "＊V51")]);
  assert.match(await reply("operator"), /V51 に切り替え/);
  assert.equal((await getCommandState({ botId, userId: operator })).data.currentEngine, "v51");
  await send([event("operator", operator, "＊V53")]);
  assert.equal((await getCommandState({ botId, userId: operator })).data.currentEngine, "v51");
});

test("handoff queues excess consents durably and retries the same grouped notice after a restart", async () => {
  let time = 100;
  const order = [user, other, "U" + "d".repeat(32)];
  const rows = order.map((userId, i) => ({
    row: i, id: "offer-" + i, userId, botId, summary: "相談内容", state: "offered",
    openedAt: time, updatedAt: time, notification: "",
  }));
  const update = row => { rows[row.row] = { ...row }; return row; };
  const repo = {
    list: async () => rows.map(row => ({ ...row })),
    update: async row => update(row),
    updateMany: async updates => updates.forEach(update),
  };
  const pushes = [];
  const build = () => createHandoffService({
    repo, now: () => time, consentEnabled: () => true,
    readConfig: () => ({ operator, origin: "https://example.test" }),
    notificationBudget: createWindowBudget({ windowMs: 600_000, perKey: 2, total: 2, now: () => time }),
    push: async (_to, messages, { retryKey }) => {
      pushes.push({ messages, retryKey });
      return { success: pushes.length !== 2 };
    },
  });
  const service = build();
  for (const [i, userId] of order.entries()) {
    await service.answerOffer({ botId, userId, verified: true, eventId: "event-" + i, offerId: "offer-" + i, choice: "yes" });
  }
  assert.deepEqual(rows.map(row => row.notification), ["sent", "queued", "queued"]);
  assert.deepEqual(rows.map(row => row.state), ["pending", "pending", "pending"]);
  assert.equal(pushes.length, 1);
  await service.flushQueuedNotifications();
  assert.match(pushes[1].messages[0].text, /2件をまとめて/);
  assert.match(rows[1].notification, /^batch:/);
  time += 60_000;
  await build().flushQueuedNotifications();
  assert.deepEqual(pushes[1], pushes[2]);
  assert.deepEqual(rows.map(row => row.notification), ["sent", "batched", "batched"]);
});
