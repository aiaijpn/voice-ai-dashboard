"use strict";

const assert = require("node:assert/strict");
const { beforeEach, test } = require("node:test");

process.env.STARTUP_CONVERSATION_ENGINE = "v50";
const operator = "U" + "f".repeat(32);
process.env.HANDOFF_OPERATOR_LINE_ID = operator;
const { state, exact, law } = require("./automation-intake-fixture");
const modelInputs = [];
const pending = [];
require.cache[require.resolve("../services/v35/callV35Ai")].exports = {
  callV35Ai: async input => {
    modelInputs.push(input);
    const output = pending.shift();
    return output
      ? { success: true, data: { aiRawText: JSON.stringify(output) } }
      : { success: false };
  },
};
const { handleEvent } = require("../line/handler");
const { runConversationEngine } = require("../services/conversationEngine");
const { buildDefaultState } = require("../services/commandStateService");
const { makeContext, warmV50, v50Status } = require("../services/v50");

let turnCount = 0;
beforeEach(() => {
  for (const key of Object.keys(state)) state[key] = [];
  modelInputs.length = 0;
  pending.length = 0;
});

async function send(userId, question) {
  const id = "v50-webhook-" + ++turnCount;
  await handleEvent({ type: "message", replyToken: id, webhookEventId: id, timestamp: Date.now(),
    source: { type: "user", userId }, message: { type: "text", text: question } }, { verified: true });
  assert.equal(state.line.at(-1)?.token, id);
  state.history = state.saved.filter(row => row.userId === userId)
    .map(row => ({ ...row, timestamp: row.timestamp || Date.now() }));
  return state.line.at(-1).messages[0].text;
}

test("an explicit V50 startup override works; V40 rollback and V50 return work through LINE", async () => {
  const user = operator;
  assert.equal(buildDefaultState().currentEngine, "v50");
  assert.match(await send(user, "＊状態"), /エンジン: V50/);
  assert.match(await send(user, "＊V40"), /V40 に切り替え/);
  assert.match(await send(user, "＊状態"), /エンジン: V40/);
  assert.match(await send(user, "＊V50"), /V50 に切り替え/);
  assert.match(await send(user, "＊状態"), /エンジン: V50/);
  assert.match(await send(user, "＊固定 金井"), /テーマ固定.*(?:使|無効)/);
  assert.equal(modelInputs.length, 0);
});

test("LINE webhook passes both speakers and preserves an AI consultation across unfamiliar wording", async () => {
  const user = "v50-work-consult";
  pending.push(
    { kind: "reply", text: "こんにちは。どんなことをご相談ですか？" },
    { kind: "reply", text: "AI活用のご相談ですね。手間のかかる仕事を一つ教えてください。" },
    { kind: "fact", id: "workServices" },
    { kind: "reply", text: "繰り返す作業から見直せます。特に時間がかかる仕事は何ですか？" },
    { kind: "fact", id: "workServices", repair: true },
  );
  assert.match(await send(user, "こんにちは"), /こんにちは/);
  assert.match(await send(user, "AI活用を相談したい"), /AI活用のご相談/);
  assert.match(await send(user, "それでどんな手伝いを頼めますか？"), /転記.*報告書.*問い合わせ/);
  assert.match(await send(user, "効率化かな"), /時間がかかる仕事/);
  assert.match(await send(user, "繰り返す作業って何？"), /先ほどの案内/);

  const third = JSON.parse(modelInputs[2].userPrompt);
  assert.equal(third.latest, "それでどんな手伝いを頼めますか？");
  assert.deepEqual(third.history.slice(-2), [
    { speaker: "利用者", text: "AI活用を相談したい" },
    { speaker: "LINE", text: "AI活用のご相談ですね。手間のかかる仕事を一つ教えてください。" },
  ]);
  assert.equal(state.stock.length, 0);
  assert.equal(state.saved.some(row => row.companyId), false);
});

test("company, legal intake, concrete automation, and common FAQ remain separate from generated claims", async () => {
  const ask = userMessage => runConversationEngine({ currentEngine: "v50", userMessage });
  assert.match((await ask("オーダースーツ金井の駐車場は？")).data.replyText, /専用駐車場はありません/);
  assert.equal((await ask(law)).data.companyId, "ikeda_law");
  assert.equal((await ask(exact)).data.companyId, "takamura_ai");
  assert.equal(modelInputs.length, 0);

  state.commonFaq = [{ company_id: "common", normalized_question: "何が聞ける？", answer_text: "公式FAQの回答", status: "active" }];
  pending.push({ kind: "lookup", query: "何が聞ける？" });
  assert.equal((await ask("ここで聞けることは？")).data.replyText, "公式FAQの回答");

  pending.push({ kind: "reply", text: "本格導入は9900円です。" });
  assert.doesNotMatch((await ask("お試しはいくら？")).data.replyText, /9900/);
  pending.push({ kind: "fact", id: "trial" });
  assert.match((await ask("初回の金額は？")).data.replyText, /5,000円（税込）/);
});

test("prior LINE wording is passed for clarification, and stale/privileged rows are excluded", async () => {
  const now = Date.now();
  const history = [
    { sourceType: "ai_reply", text: "古い発言", timestamp: now - 31 * 60 * 1000 },
    { sourceType: "admin_message", text: "スタッフの情報", timestamp: now - 200 },
    { sourceType: "ai_reply", text: "候補の名前を教えてください。", timestamp: now - 100 },
  ];
  assert.deepEqual(makeContext(history, now), [{ speaker: "LINE", text: "候補の名前を教えてください。" }]);
  pending.push({ kind: "fact", id: "workServices", repair: true });
  const r = await runConversationEngine({ currentEngine: "v50", userMessage: "候補とは？", conversationHistory: history });
  assert.match(r.data.replyText, /先ほどの案内が話題とずれていました/);
  assert.match(JSON.parse(modelInputs[0].userPrompt).history[0].text, /候補の名前/);
});

test("startup probe verifies the live model contract without using user history", async () => {
  pending.push(
    { kind: "fact", id: "workServices" },
    { kind: "explain", text: "図面から数量を求めるなら数量拾い出し、価格まで含める工程は積算です。" },
    { kind: "explain", text: "この物流の話では倉庫間で荷物を移動することです。" },
  );
  await warmV50();
  assert.deepEqual(v50Status(), { state: "ready", context: true, estimatingTerm: true, logisticsTerm: true });
  assert.equal(modelInputs[0].rid, "v50-startup-probe");
  assert.equal(modelInputs[0].textFormat.type, "json_schema");
  assert.equal(modelInputs[0].textFormat.strict, true);
});

test("a concrete estimating consultation is summarized, and only explicit consent requests handoff", async () => {
  const user = "v50-estimate-handoff";
  pending.push(
    { kind: "reply", text: "見積もり工程のどこに手間がかかっていますか？" },
    { kind: "reply", text: "拾い上げの対象を一つか二つ教えてください。" },
    { kind: "wrap", text: "見積もり工程のAI化で、作業日数・運搬・機材の拾い上げが負担なのですね。まず案件1件の拾い上げ結果を一覧にし、人が確かめる形から試せます。" },
  );
  await send(user, "仕事として見積もり工程にAIを使いたい");
  await send(user, "拾い出す項目が多くて大変");
  const reply = await send(user, "作業日数、運搬、機材など");
  assert.match(reply, /作業日数・運搬・機材.*案件1件/s);
  assert.match(reply, /「引き継いで」と送ってください/);
  assert.equal(state.saved.at(-1).operatorMemo, "v50-handoff-offer");
  assert.equal(state.saved.at(-1).companyId, "");

  assert.match(await send(user, "引き継いで"), /引継ぎ受付を進めます/);
  assert.equal(modelInputs.length, 3);
  assert.equal(state.saved.at(-1).companyId, "takamura_ai");
  assert.equal(state.saved.at(-1).operatorMemo, undefined);
});

test("a handoff request without a fresh offer cannot produce a ticket signal", async () => {
  const expired = { sourceType: "ai_reply", operatorMemo: "v50-handoff-offer", text: "引継ぎの提案",
    timestamp: Date.now() - 31 * 60000 };
  pending.push({ kind: "reply", text: "まずご相談の内容を一つ教えてください。" });
  const r = await runConversationEngine({ currentEngine: "v50", userMessage: "引き継いで", conversationHistory: [expired] });
  assert.equal(r.data.handoffRequested, undefined);
  assert.equal(r.data.companyId, null);
});

test("the reported LINE terminology conversation stays in context through a FAQ miss or generic answer", async () => {
  const user = "v50-construction-term";
  pending.push({ kind: "reply", text: "工事見積もりではどの工程に手間がかかりますか？" });
  await send(user, "工事の見積もりで、資材や機材の拾い上げに時間がかかります");
  assert.match(await send(user, "＊状態"), /エンジン: V50/);
  pending.push(
    { kind: "lookup", query: "拾い上げの正式名称" },
    { kind: "explain", text: "数量を拾う段階なら数量拾い出し、単価を掛けて費用を出すところまでなら工事積算です。" },
  );
  assert.match(await send(user, "拾い上げの正式名称は？"), /数量拾い出し.*工事積算/);
  pending.push(
    { kind: "reply", text: "会社名やテーマを教えてください。" },
    { kind: "explain", text: "先ほどの見積もりの話なら、拾い上げは材料や機材などの所要量を洗い出す作業です。" },
  );
  const repair = await send(user, "全く知らない言葉には対応が出来ないか");
  assert.match(repair, /見積もり.*拾い上げ/);
  assert.doesNotMatch(repair, /会社名|テーマ/);
  assert.match(modelInputs.at(-1).systemPrompt, /日本語の業務用語の質問に/);
  assert.equal(state.stock.length, 0);
});

test("a separate industry uses earlier logistics context even when the latest wording omits the term", async () => {
  const user = "v50-logistics-term";
  pending.push(
    { kind: "reply", text: "倉庫同士の移動についてですね。" },
    { kind: "explain", text: "この会話の横持ちは、倉庫や拠点の間で荷物を移すことです。" },
  );
  await send(user, "配送先に送る前に倉庫間で移動することを横持ちと呼んでいます");
  assert.match(await send(user, "それってどういう意味？"), /横持ち.*拠点の間/);
  const call = JSON.parse(modelInputs.at(-1).userPrompt);
  assert.equal(call.latest, "それってどういう意味？");
  assert.match(call.history[0].text, /倉庫間.*横持ち/);
});

test("when the model is unavailable, a terminology question asks for a usage example without V40", async () => {
  const r = await runConversationEngine({ currentEngine: "v50", userMessage: "トントン帳って何？" });
  assert.match(r.data.replyText, /どんな作業の中/);
  assert.doesNotMatch(r.data.replyText, /会社名|テーマ/);
  assert.equal(state.stock.length, 0);
});
