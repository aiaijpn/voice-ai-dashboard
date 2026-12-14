"use strict";

const assert = require("node:assert/strict");
const { beforeEach, test } = require("node:test");
const { exact, state } = require("./automation-intake-fixture");
const { runConversationEngine } = require("../services/conversationEngine");
const { processMessage } = require("../services/messageService");
const { setCurrentEngine } = require("../services/commandStateService");
const { findCommonReply } = require("../services/v40/commonFaq");

const botId = "voice-ai-dashboard";
const question = "LINEでAIが回答出来るの？";
const activeAnswer = "AIが最初の窓口です。";
function common(answer = activeAnswer, { status = "active", pattern = question + " | これAIが答えてる？" } = {}) {
  return { company_id: "common", normalized_question: question, question_pattern: pattern, answer_text: answer, status };
}

beforeEach(() => { for (const key of Object.keys(state)) state[key] = []; });

test("common FAQ uses exact normalized aliases, active rows, and an unambiguous answer", () => {
  assert.equal(findCommonReply("ＬＩＮＥで AI が回答出来るの?", [common()]), activeAnswer);
  assert.equal(findCommonReply("これAIが答えてる？", [common()]), activeAnswer);
  assert.equal(findCommonReply("LINE", [common()]), "");
  assert.equal(findCommonReply("LINEでAIが回答出来るの？予約もしたい", [common()]), "");
  assert.equal(findCommonReply(question, [common("下書き", { status: "draft" })]), "");
  assert.equal(findCommonReply(question, [common("空でない"), common("違う回答")]), "");
  assert.equal(findCommonReply(question, [common(), common("別案", { status: "draft" })]), activeAnswer);
  assert.equal(findCommonReply(question, [{ ...common(), company_id: "kanai_suit" }]), "");
});

test("V40 returns an active answer without a company label or a question-stock entry", async () => {
  state.commonFaq = [common()];
  const userId = "active-common";
  await setCurrentEngine({ botId, userId, engine: "v40" });
  const result = await processMessage({ bot_id: botId, userId, text: question });
  assert.equal(result.success, true, result.message);
  assert.equal(result.data.replyText, activeAnswer);
  assert.equal(result.data.companyId, "");
  assert.equal(state.stock.length, 0);
  assert.deepEqual(state.saved.map(({ companyId }) => companyId), ["", ""]);
});

test("unpublished data never replies in V40, and other engines never use the common block", async () => {
  state.commonFaq = [common("非公開", { status: "draft" })];
  for (const currentEngine of ["v40", "v35", "v37", "v381"]) {
    const result = await runConversationEngine({ currentEngine, userMessage: question });
    assert.equal(result.success, true, result.message);
    assert.doesNotMatch(result.data.replyText, /非公開/);
  }
  state.commonFaq = [common()];
  for (const currentEngine of ["v35", "v37", "v381"]) {
    const result = await runConversationEngine({ currentEngine, userMessage: question });
    assert.equal(result.success, true, result.message);
    assert.notEqual(result.data.replyText, activeAnswer);
  }
});

test("company-specific replies and recognized intake keep priority over a common alias", async () => {
  state.commonFaq = [common("会社はどこですか？", { pattern: "駐車場は？ | 納期は？ | " + exact })];
  const params = {
    currentEngine: "v40",
    v40StartedAt: 100,
    conversationHistory: [{ role: "user", companyId: "kanai_suit", timestamp: "101" }],
    bot_id: botId, userId: "v40-parking",
  };
  const parking = await runConversationEngine({ ...params, userMessage: "駐車場は？" });
  assert.match(parking.data.replyText, /専用駐車場はありません/);
  assert.equal(parking.data.companyId, "kanai_suit");
  const delivery = await runConversationEngine({ ...params, userMessage: "納期は？" });
  assert.equal(delivery.data.companyId, "kanai_suit");
  assert.match(delivery.data.replyText, /未登録/);
  const intake = await runConversationEngine({ ...params, userMessage: exact });
  assert.match(intake.data.replyText, /業務自動化のご相談/);
});

test("a standalone operational question can use a neutral common response", async () => {
  state.commonFaq = [common("どのお店ですか？", { pattern: "駐車場は？" })];
  const result = await runConversationEngine({ currentEngine: "v40", userMessage: "駐車場は？" });
  assert.equal(result.data.replyText, "どのお店ですか？");
  assert.equal(result.data.companyId, null);
});

test("when common lookup fails, existing company replies remain available", async (t) => {
  const v40Path = require.resolve("../services/v40");
  const service = require("../services/companyWikiService");
  const oldModule = require.cache[v40Path];
  const patch = t.mock.method(service, "readV40WikiItems", async () => { throw new Error("test read unavailable"); });
  delete require.cache[v40Path];
  try {
    const { runV40 } = require("../services/v40");
    const r = await runV40({ userMessage: "オーダースーツ金井の駐車場は？" });
    assert.equal(r.success, true);
    assert.match(r.data.replyText, /専用駐車場はありません/);
    assert.equal(patch.mock.callCount(), 1);
  } finally {
    require.cache[v40Path] = oldModule;
  }
});
