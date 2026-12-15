"use strict";

const assert = require("node:assert/strict");
const { beforeEach, test } = require("node:test");

const { state, exact, law } = require("./automation-intake-fixture");
process.env.STARTUP_CONVERSATION_ENGINE = "v52";
const operator = "U" + "f".repeat(32);
process.env.HANDOFF_OPERATOR_LINE_ID = operator;
delete process.env.CONVERSATION_ENGINE_VERSION;

const calls = [], outputs = [];
require.cache[require.resolve("../services/v35/callV35Ai")].exports = {
  callV35Ai: async input => {
    calls.push(input);
    const output = outputs.shift();
    if (output instanceof Error) throw output;
    if (output === undefined) return { success: false };
    return { success: true, data: { aiRawText: typeof output === "string" ? output : JSON.stringify(output) } };
  },
};
const { handleEvent } = require("../line/handler");
const { runConversationEngine } = require("../services/conversationEngine");
const { buildDefaultState } = require("../services/commandStateService");
const { createHandoffService } = require("../services/handoffService");
const { CLARIFY, INVITE } = require("../services/v52/workScope");

const allow = { scope: "in_scope" };
const clarify = { scope: "clarify" };
const classifyName = "v52_work_scope";
let nextId = 0;

beforeEach(() => {
  for (const key of Object.keys(state)) state[key] = [];
  calls.length = 0;
  outputs.length = 0;
});

async function send(text) {
  const id = "v52-" + ++nextId;
  await handleEvent({ type: "message", replyToken: id, webhookEventId: id, timestamp: Date.now(),
    source: { type: "user", userId: operator }, message: { type: "text", text } }, { verified: true });
  assert.equal(state.line.at(-1)?.token, id);
  state.history = state.saved.map(row => ({ ...row, text: row.userMessage || row.aiReply, timestamp: row.timestamp || Date.now() }));
  return state.line.at(-1).messages[0].text;
}

test("V52 is the default and the LINE engine selection can roll back to V51", async () => {
  assert.equal(buildDefaultState().currentEngine, "v52");
  assert.match(await send("＊状態"), /エンジン: V52/);
  assert.match(await send("＊V51"), /V51 に切り替え/);
  assert.match(await send("＊V52"), /V52 に切り替え/);
  assert.match(await send("＊エンジン"), /＊V52/);
  assert.equal(calls.length, 0);
});

test("unrelated questions never reach answer generation, legal intake or company routing", async () => {
  for (const question of ["今日の天気は？", "最近何してるの？", "大阪までの経路を教えて", law,
    "請求書の転記を自動化したい。あと明日の天気も教えて", "業務改善のため今日の天気を教えて"]) {
    outputs.push(clarify);
    assert.equal(await send(question), CLARIFY);
    const input = calls.at(-1);
    assert.equal(input.textFormat.name, classifyName);
    assert.equal(JSON.parse(input.userPrompt).latest, question);
  }
  assert.equal(calls.length, 6);
  assert.equal(state.wiki.length, 0);
  assert.equal(state.stock.length, 0);
  assert.ok(state.saved.every(row => !row.companyId));
});

test("a topic change after a business consultation still requires an explanation", async () => {
  outputs.push(allow);
  assert.match(await send(exact), /業務自動化/);
  outputs.push(clarify);
  assert.equal(await send("大阪までの経路を教えて"), CLARIFY);
  const input = JSON.parse(calls.at(-1).userPrompt);
  assert.ok(input.history.some(row => row.text === exact));
  assert.match(await send("はい"), /どんな仕事で、何を改善したいか/);
  assert.equal(calls.length, 2);

  outputs.push(allow, { kind: "reply", text: "納品記録の住所と時間帯をシートで整理し、配車候補を作れます。" });
  assert.match(await send("大阪への納品で、毎朝3台分の配送ルートを手で決める作業を短縮したいです"), /配車候補/);
  assert.equal(calls.at(-1).textFormat.name, "v51_conversation_action");
  assert.match(calls.at(-1).systemPrompt, /天候による現場日程の調整/);
});

test("a negative reply to the scope question invites a work topic without another model call", async () => {
  outputs.push(clarify);
  assert.equal(await send("最近何してるの？"), CLARIFY);
  assert.equal(await send("関係ありません"), INVITE);
  assert.equal(calls.length, 1);
});

test("missing and malformed classifier responses stop before any answer or V40 fallback", async () => {
  for (const output of [undefined, "{}", "{broken", new Error("offline")]) {
    outputs.push(output);
    const r = await runConversationEngine({ currentEngine: "v52", userMessage: "今日の天気は？" });
    assert.equal(r.data.replyText, CLARIFY);
    assert.equal(r.data.lineHandoffSummary, undefined);
  }
  assert.ok(calls.every(call => call.textFormat.name === classifyName));
});

test("the V52 LINE route still answers official menu questions and terminology follow-ups", async () => {
  outputs.push(allow, { kind: "fact", id: "trial" });
  assert.match(await send("お試しサービスの料金は？"), /5,000円/);
  outputs.push(allow, { kind: "reply", text: "工事見積の工程を教えてください。" });
  await send("工事見積で資材の拾い出しが負担です");
  outputs.push(allow, { kind: "reply", text: "数量拾い出しです。" }, "図面から資材の数量を数える数量拾い出しのことです。");
  assert.match(await send("それってどういう意味？"), /資材の数量/);
  assert.match(calls.at(-1).systemPrompt, /栄一の窓口の対象/);
});

test("V52 retains the V51 opt-in summary and skips legacy immediate notification", async () => {
  const context = [{ sourceType: "user_message", text: exact, timestamp: Date.now() }];
  const summary = "請求書に転記する手間を減らしたい。";
  outputs.push(allow, { kind: "wrap", text: "見積書1件から試せます。", summary });
  const r = await runConversationEngine({ currentEngine: "v52", userMessage: "栄一さんに引き継いで", conversationHistory: context });
  assert.equal(r.data.lineHandoffSummary, summary);

  const { buildProcessMessageSuccessData } = require("../services/messageService/buildReply");
  const result = buildProcessMessageSuccessData({ parsed: { currentEngine: "v52", companyId: "takamura_ai" } });
  assert.equal(result.currentEngine, "v52");
  const service = createHandoffService({
    readConfig: () => ({ operator: "U" + "a".repeat(32), origin: "https://example.test" }),
    repo: { list: async () => [], add: () => assert.fail("Legacy ticket was created") },
    push: () => assert.fail("Legacy LINE notification was sent"),
  });
  await service.inbound({
    verified: true, botId: "bot", userId: "U" + "b".repeat(32),
    eventId: "v52-intake", eventTime: Date.now(), text: exact,
  }, async () => result);
});
