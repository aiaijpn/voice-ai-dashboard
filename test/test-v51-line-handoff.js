"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHmac } = require("node:crypto");
const { state } = require("./automation-intake-fixture");
process.env.STARTUP_CONVERSATION_ENGINE = "v51";
const answers = [];
const modelCalls = [];
require.cache[require.resolve("../services/v35/callV35Ai")].exports = {
  callV35Ai: async (input) => {
    modelCalls.push(input);
    return { success: true, data: { aiRawText: JSON.stringify(answers.shift()) } };
  },
};
const { createHandoffService, handoffService } = require("../services/handoffService");
const { warmV50, v50Status } = require("../services/v50");
const { parseChoice, TTL_MS } = require("../services/v51/lineOffer");

const person = "U" + "a".repeat(32);
const other = "U" + "b".repeat(32);
const operator = "U" + "c".repeat(32);
const botId = process.env.BOT_ID || "voice-ai-dashboard";
const summary = "見積書からExcelへの転記に時間がかかり、手入力を減らしたい。";
const advice = "見積書1件を使って、転記の自動化を小さく試せます。";
const secret = "offline-v51-webhook-fixture";
const origin = "https://example.test";

function fixture(options = {}) {
  let time = Date.now(), count = 0;
  const rows = [], pushes = [];
  const repo = {
    list: async () => rows.map(row => ({ ...row })),
    add: async record => {
      const row = { ...record, row: rows.length + 2 };
      rows.push(row);
      return { ...row };
    },
    update: async record => {
      if (options.failUpdate?.(record)) throw new Error("Offline write failure");
      rows[record.row - 2] = { ...record };
      return record;
    },
  };
  const create = () => createHandoffService({
    repo, now: () => time, readConfig: () => ({ operator, origin }),
    consentEnabled: () => options.enabled !== false,
    push: async (to, messages, opts) => {
      pushes.push({ to, messages, opts });
      return options.push?.(pushes.length) || { success: true };
    },
  });
  const service = create();
  const event = (extra = {}) => ({
    botId, userId: person, eventTime: time, eventId: "ev-" + ++count, verified: true, ...extra,
  });
  const offer = async (input = {}, text = summary) => {
    let message;
    const reply = async () => ({ currentEngine: "v51", companyId: "takamura_ai" });
    await service.inbound(event(input), reply, {
      replyWithOffer: async makeOffer => { message = await makeOffer(text); return reply(); },
    });
    return message;
  };
  const decide = (data, extra) => event({ ...parseChoice(data), ...extra });
  const item = (message, n = 0) => message.quickReply.items[n].action.data;
  return { rows, pushes, create, service, offer, event, decide, item, advance: ms => { time += ms; } };
}

test("signed official LINE flow previews a V51 summary, then sends exactly that summary to the operator", async (t) => {
  const f = fixture();
  const { inbound, answerOffer } = handoffService;
  const oldSecret = process.env.LINE_CHANNEL_SECRET;
  process.env.LINE_CHANNEL_SECRET = secret;
  Object.assign(handoffService, { inbound: f.service.inbound, answerOffer: f.service.answerOffer });
  t.after(() => {
    Object.assign(handoffService, { inbound, answerOffer });
    if (oldSecret === undefined) delete process.env.LINE_CHANNEL_SECRET;
    else process.env.LINE_CHANNEL_SECRET = oldSecret;
  });
  const app = require("../server");
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });

  async function deliver(id, event, opts = {}) {
    const body = JSON.stringify({ events: [{
      replyToken: id, webhookEventId: id, timestamp: Date.now(), mode: "active",
      source: { type: "user", userId: person }, ...event,
    }] });
    const sig = createHmac("sha256", secret).update(body).digest("base64");
    const response = await fetch(`http://127.0.0.1:${server.address().port}/webhook`, {
      method: "POST", headers: { "content-type": "application/json", "x-line-signature": opts.invalid ? "bad" : sig }, body,
    });
    assert.equal(response.status, opts.invalid ? 401 : 200);
    if (opts.noReply || opts.invalid) return;
    for (let i = 0; !state.line.some(row => row.token === id) && i < 100; i++) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    const reply = state.line.find(row => row.token === id);
    assert.ok(reply, id);
    return reply.messages;
  }
  const message = text => ({ type: "message", message: { type: "text", text } });

  assert.match((await deliver("engine", message("＊状態")))[0].text, /エンジン: V51/);
  answers.push({ kind: "reply", text: "どの工程に手間がかかっていますか？", summary: "" });
  await deliver("first", message("AI活用を相談したい"));
  state.history = state.saved.map(row => ({ ...row, text: row.userMessage || row.aiReply, timestamp: row.timestamp || Date.now() }));
  answers.push({ kind: "wrap", text: advice, summary });
  const preview = await deliver("wrap", message("見積書をExcelに手入力しています。毎回30分かかります"));
  assert.equal(modelCalls.at(-1).textFormat.name, "v51_conversation_action");
  assert.ok(modelCalls.at(-1).textFormat.schema.required.includes("summary"));
  assert.deepEqual(preview[0], { type: "text", text: advice });
  assert.equal(preview[1].text, `この相談の要点を、栄一さんにLINEで送りますか？\n\n送る内容\n${summary}`);
  assert.deepEqual(preview[1].quickReply.items.map(item => item.action.label), ["送る", "今は送らない"]);
  assert.deepEqual(await f.service.list(), []);
  assert.equal(f.pushes.length, 0);

  const confirm = { type: "postback", postback: { data: f.item(preview[1]) } };
  await deliver("unsigned", confirm, { invalid: true });
  await deliver("group", { ...confirm, source: { type: "group", userId: person } }, { noReply: true });
  const wrongUser = await deliver("other", { ...confirm, source: { type: "user", userId: other } });
  assert.match(wrongUser[0].text, /使えなく/);
  assert.equal(f.pushes.length, 0);
  assert.equal(state.line.some(row => row.token === "group"), false);

  const accepted = await deliver("approved", confirm);
  assert.equal(accepted[0].text, "相談の要点を栄一さんにLINEで送りました。");
  assert.equal(f.pushes.length, 1);
  const [push] = f.pushes;
  assert.equal(push.to, operator);
  assert.match(push.messages[0].text, new RegExp(summary));
  assert.ok(push.messages[0].text.endsWith(`${origin}/operator/handoffs/${f.rows[0].id}`));
  assert.equal(push.messages[0].text.includes(advice), false);
  assert.equal(push.messages[0].text.includes(person), false);
  assert.equal(f.rows[0].notification, "sent");
  assert.equal((await f.service.list())[0].state, "pending");
  assert.equal(modelCalls.length, 2, "postbacks must not enter the conversation engine");
});

test("decline is persistent and cannot later be replayed as consent", async () => {
  const f = fixture();
  const preview = await f.offer();
  const denied = await f.service.answerOffer(f.decide(f.item(preview, 1)));
  assert.match(denied[0].text, /送りません/);
  assert.equal(f.rows[0].summary, "");
  assert.deepEqual(await f.service.list(), []);
  await f.create().answerOffer(f.decide(f.item(preview)));
  assert.equal(f.pushes.length, 0);
});

test("unverified, invalid, superseded and expired offers cannot send a summary", async () => {
  const f = fixture();
  assert.equal(await f.offer({ verified: false }), undefined);
  assert.equal(await f.offer({}, "http://example.test"), null);
  const old = await f.offer();
  const newer = await f.offer({}, "手集計を減らしたい。");
  await f.service.answerOffer(f.decide(f.item(old)));
  await f.service.answerOffer(f.decide(f.item(newer), { botId: "other-bot" }));
  assert.equal(await f.service.answerOffer(f.decide(f.item(newer), { verified: false })), null);
  f.advance(TTL_MS + 1);
  await f.service.answerOffer(f.decide(f.item(newer)));
  assert.equal(f.pushes.length, 0);
  assert.deepEqual(await f.service.list(), []);
});

test("confirmations are deduplicated across repeat taps and instance restart", async () => {
  const f = fixture();
  const preview = await f.offer();
  const action = f.decide(f.item(preview));
  await Promise.all([f.service.answerOffer(action), f.service.answerOffer(f.decide(f.item(preview)))]);
  await f.create().answerOffer(action);
  assert.equal(f.pushes.length, 1);
  assert.equal((await f.service.list()).length, 1);
});

test("a LINE failure is reported as unconfirmed and retry uses the same content and retry key", async () => {
  const f = fixture({ push: n => ({ success: n > 1 }) });
  const preview = await f.offer();
  const failure = await f.service.answerOffer(f.decide(f.item(preview)));
  assert.match(failure[0].text, /確認できません/);
  assert.equal(f.rows[0].notification, "failed");
  assert.match((await f.create().answerOffer(f.decide(f.item(failure[0]))))[0].text, /送りました/);
  assert.deepEqual(f.pushes[0], f.pushes[1]);
  assert.equal(f.pushes[1].opts.retryKey, f.rows[0].id);
});

test("if the LINE receipt cannot be saved, retry reuses the same request instead of duplicating it", async () => {
  let writes = 0;
  const f = fixture({ failUpdate: row => row.notification === "sent" && ++writes === 1 });
  const preview = await f.offer();
  const uncertain = await f.service.answerOffer(f.decide(f.item(preview)));
  assert.match(uncertain[0].text, /確認できません/);
  assert.match((await f.create().answerOffer(f.decide(f.item(uncertain[0]))))[0].text, /送りました/);
  assert.deepEqual(f.pushes[0], f.pushes[1]);
});

test("an existing V50 ticket is reused without registering a second consultation", async () => {
  const f = fixture();
  await f.service.inbound(f.event(), async () => ({ companyId: "takamura_ai" }));
  const [legacy] = await f.service.list();
  assert.equal(f.pushes.length, 1);
  const preview = await f.offer();
  await f.service.answerOffer(f.decide(f.item(preview)));
  assert.ok(f.pushes.at(-1).messages[0].text.endsWith(`/operator/handoffs/${legacy.id}`));
  assert.equal((await f.service.list()).length, 1);
  assert.equal(await f.offer(), null);
});

test("disabled LINE handoff never presents consent, and ordinary V51 intake never pushes", async () => {
  const f = fixture({ enabled: false });
  assert.equal(await f.offer(), null);
  assert.deepEqual(f.rows, []);
  const enabled = fixture();
  await enabled.service.inbound(enabled.event(), async () => ({ currentEngine: "v51", companyId: "takamura_ai" }));
  assert.equal(enabled.pushes.length, 0);
  assert.deepEqual(enabled.rows, []);
});


test("the V51 boot probe checks the real summary schema without delivering a LINE message", async () => {
  answers.push(
    { kind: "fact", id: "workServices" },
    { kind: "explain", text: "この作業は数量拾い出しです。" },
    { kind: "explain", text: "倉庫間の商品移動のことです。" },
    { kind: "wrap", text: advice, summary },
  );
  const prior = state.line.length;
  await warmV50({ includeLineSummary: true });
  assert.equal(v50Status().state, "ready");
  assert.equal(v50Status().lineSummary, true);
  assert.equal(modelCalls.at(-1).textFormat.name, "v51_conversation_action");
  assert.equal(state.line.length, prior);
});
