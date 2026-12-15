"use strict";

const assert = require("node:assert/strict");
const { beforeEach, test } = require("node:test");
const { exact, law, state } = require("./automation-intake-fixture");
const { executeCommand } = require("../services/commandService");
const { parseCommand } = require("../services/commandService/parseCommand");
const { getCommandState, setCurrentTheme, setPendingThemeConfirm } = require("../services/commandStateService");
const { runConversationEngine } = require("../services/conversationEngine");
const { processMessage } = require("../services/messageService");
const { handleEvent } = require("../line/handler");

const botId = "voice-ai-dashboard";
delete process.env.BOT_ID;

beforeEach(() => {
  for (const key of Object.keys(state)) state[key] = [];
});

function settings(userId) {
  return getCommandState({ botId, userId }).then((result) => result.data);
}

async function command(userId, text) {
  const result = await executeCommand({ botId, userId, text });
  assert.equal(result.success, true);
  return result.data;
}

async function send(userId, text) {
  const result = await processMessage({ bot_id: botId, userId, text });
  assert.equal(result.success, true, result.message);
  return result.data;
}

function appendUserHistory() {
  state.history = state.saved.filter((row) => row.sourceType === "user_message");
}

test("V40 is the startup default and engine selection, state and help do not expose old theme settings", async () => {
  const user = "v40-commands";
  assert.equal((await settings(user)).currentEngine, "v40");
  assert.match((await command(user, "＊状態")).replyText, /V40[\s\S]*無効/);
  assert.equal(typeof (await settings(user)).v40StartedAt, "number");
  assert.deepEqual(parseCommand("*v4.0"), { type: "set_engine", engine: "v40" });
  assert.equal(parseCommand("V40"), null);
  assert.match((await command(user, "＊エンジン")).replyText, /＊V40/);
  assert.match((await command(user, "＊V40")).replyText, /V40 に切り替え/);
  assert.match((await command(user, "＊状態")).replyText, /V40[\s\S]*無効/);
  assert.doesNotMatch((await command(user, "＊使い方")).replyText, /＊固定|＊解除/);
  assert.doesNotMatch((await command(user, "＊コマンド")).replyText, /＊固定|＊解除/);
  assert.equal((await settings(user)).currentEngine, "v40");
  assert.equal((await settings("another-user")).currentEngine, "v40");
  assert.match((await command(user, "＊通常")).replyText, /V35 に切り替え/);
  assert.equal((await settings(user)).currentEngine, "v35");
  assert.equal((await settings("another-user")).currentEngine, "v40");
});

test("fixed-theme commands do not change saved legacy state and V381 can resume it", async () => {
  const user = "v40-restore";
  const pendingThemeConfirm = { candidates: [{ companyId: "ikeda_law" }] };
  await command(user, "＊V381");
  await setCurrentTheme({ botId, userId: user, companyId: "kanai_suit" });
  await setPendingThemeConfirm({ botId, userId: user, pendingThemeConfirm });
  await command(user, "＊V40");

  for (const text of ["＊固定 池田", "＊固定", "＊解除", "＊解除する", "＊テーマ", "＊テーマ一覧", "池田に固定"]) {
    const result = await command(user, text);
    assert.equal(result.handled, true);
    assert.match(result.replyText, /テーマ固定を使いません/);
  }
  const active = await settings(user);
  assert.equal(active.currentTheme, "kanai_suit");
  assert.deepEqual(active.pendingThemeConfirm, pendingThemeConfirm);
  await command(user, "＊V381");
  assert.match((await command(user, "＊テーマ")).replyText, /金井/);
  assert.equal((await send(user, "駐車場は？")).companyId, "kanai_suit");
  assert.match((await command(user, "＊解除する")).replyText, /解除しました/);
  assert.equal((await settings(user)).currentTheme, "");
});

test("V40 accepts current topic, follows short questions and switches to an explicitly new company", async () => {
  const user = "v40-conversation";
  await setCurrentTheme({ botId, userId: user, companyId: "ikeda_law" });
  await command(user, "＊V40");
  assert.equal((await send(user, "スーツを作りたい")).companyId, "kanai_suit");
  appendUserHistory();

  const parking = await send(user, "駐車場は？");
  assert.equal(parking.companyId, "kanai_suit");
  assert.match(parking.replyText, /専用駐車場はありません/);
  assert.equal(state.wiki.at(-1).faqKey, "parking");
  appendUserHistory();

  assert.equal((await send(user, "納期は？")).companyId, "kanai_suit");
  assert.equal(state.stock.at(-1).company_id, "kanai_suit");
  appendUserHistory();

  assert.equal((await send(user, "相続の相談がしたい")).companyId, "ogata_souzoku");
  appendUserHistory();
  assert.equal((await send(user, "料金は？")).companyId, "ogata_souzoku");
  assert.equal((await settings(user)).currentTheme, "ikeda_law");
  assert.equal(state.ai.length, 0);
});

test("V40 ignores old history, asks about close matches and does not revive a topic after ambiguity", async () => {
  const user = "v40-clarification";
  await command(user, "＊V40");
  const { v40StartedAt } = await settings(user);
  state.history = [{ sourceType: "user_message", userMessage: "駐車場は？", companyId: "kanai_suit", timestamp: v40StartedAt - 1 }];
  assert.match((await send(user, "駐車場は？")).replyText, /具体的に/);
  assert.equal(state.wiki.length, 0);
  assert.equal(state.stock.length, 0);

  await send(user, "スーツを作りたい");
  appendUserHistory();
  const ambiguous = await send(user, "金井のスーツと尾形の相続相談");
  assert.equal(ambiguous.companyId, "");
  assert.match(ambiguous.replyText, /具体的に/);
  appendUserHistory();
  assert.equal((await send(user, "駐車場は？")).companyId, "");
  assert.equal((await send(user, "東京の天気は？")).companyId, "");
});

test("consultation routing ignores legacy locks at both engine and message entry points", async () => {
  const user = "v40-intake";
  const prior = { kind: "consultation-intake-switch", fromTheme: "ikeda_law", companyId: "takamura_ai", originalText: exact };
  await setCurrentTheme({ botId, userId: user, companyId: "ikeda_law" });
  await setPendingThemeConfirm({ botId, userId: user, pendingThemeConfirm: prior });
  await command(user, "＊V40");
  const direct = await runConversationEngine({ currentEngine: "v40", forcedTheme: "ikeda_law", userMessage: exact });
  assert.equal(direct.data.companyId, "takamura_ai");
  assert.match((await send(user, "はい")).replyText, /具体的に/);
  assert.equal((await send(user, exact)).companyId, "takamura_ai");
  assert.equal((await send(user, law)).companyId, "ikeda_law");
  assert.deepEqual((await settings(user)).pendingThemeConfirm, prior);
  assert.equal(state.wiki.length, 0);
});

test("LINE webhook selects V40 for the operator and releases old menu numbers", async t => {
  const user = "U" + "f".repeat(32);
  const previous = process.env.HANDOFF_OPERATOR_LINE_ID;
  process.env.HANDOFF_OPERATOR_LINE_ID = user;
  t.after(() => {
    if (previous === undefined) delete process.env.HANDOFF_OPERATOR_LINE_ID;
    else process.env.HANDOFF_OPERATOR_LINE_ID = previous;
  });
  await setPendingThemeConfirm({ botId, userId: user, pendingThemeConfirm: { candidates: [{ companyId: "kanai_suit" }] } });
  async function incoming(text, id) {
    await handleEvent({
      type: "message",
      webhookEventId: id,
      timestamp: Date.now(),
      source: { type: "user", userId: user },
      message: { type: "text", text, id },
      replyToken: id,
    }, { verified: true });
    return state.line.at(-1)?.messages[0]?.text;
  }
  assert.match(await incoming("＊V40", "evt-v40-select"), /V40 に切り替え/);
  assert.match(await incoming("＊固定 金井", "evt-v40-lock"), /テーマ固定を使いません/);
  const reply = await incoming("1", "evt-v40-offer");
  assert.equal(state.line.at(-1).token, "evt-v40-offer");
  assert.match(reply, /受付|受け付け/);
});
