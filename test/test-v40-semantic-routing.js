"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { exact, state } = require("./automation-intake-fixture");
const calls = [];
const runtimePath = require.resolve("../services/v40/semanticFaqRuntime");
require.cache[runtimePath] = { id: runtimePath, filename: runtimePath, loaded: true,
  exports: { findCommonSemantic: async (question) => {
    calls.push(question);
    return question === "LINEでなにが出来る？" ? "相談の入口です。" : "";
  } } };
const { runConversationEngine } = require("../services/conversationEngine");
const expected = "このLINEで何が聞ける？";
const result = (text, extra = {}) => runConversationEngine({ currentEngine: "v40", userMessage: text, ...extra });

test("only V40 exact misses reach semantics and accepted answers bypass question stock", async () => {
  state.commonFaq = [{ company_id: "common", status: "active", question_pattern: expected,
    normalized_question: expected, answer_text: "既存の完全一致。" }];
  assert.equal((await result(expected)).data.replyText, "既存の完全一致。");
  assert.equal((await result("LINEでなにが出来る？")).data.replyText, "相談の入口です。");
  assert.equal(state.stock.length, 0);
  const unrelated = await result("東京の天気は？");
  assert.match(unrelated.data.replyText, /具体的に/);
  await result("LINEでなにが出来る？", { currentEngine: "v35" });
  await result(exact);
  const parking = await result("駐車場は？", { v40StartedAt: 100,
    conversationHistory: [{ role: "user", companyId: "kanai_suit", timestamp: "101" }] });
  assert.match(parking.data.replyText, /専用駐車場はありません/);
  state.commonFaq.push({ ...state.commonFaq[0], answer_text: "競合する回答" });
  await result(expected);
  assert.deepEqual(calls, ["LINEでなにが出来る？", "東京の天気は？"]);
});
