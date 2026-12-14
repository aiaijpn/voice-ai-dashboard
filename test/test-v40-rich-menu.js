"use strict";

const assert = require("node:assert/strict");
const { beforeEach, test } = require("node:test");
const { exact, law, state } = require("./automation-intake-fixture");
const { processMessage } = require("../services/messageService");
const { runConversationEngine } = require("../services/conversationEngine");
const { resolveRichMenu, previousTopic } = require("../services/v40/richMenu");

const cases = [
  ["どんな事例がある？", "cases", /問い合わせ受付.*カレンダー/],
  ["AIとの会話をシートに残したい", "tips", /日付・決めたこと・次の一手・期限/],
  ["どの仕事からAIを使えばいい？", "problems", /転記.*週報/],
  ["お試しって何を頼めるの？", "trial", /5,000円（税込）.*①.*②.*③/],
  ["栄一について詳しく教えて", "about", /株式会社コアファイン.*システムエンジニア/],
  ["どうやって相談すればいい？", "consult", /報告書.*個人情報は不要/],
];

beforeEach(() => { for (const name of Object.keys(state)) state[name] = []; });

for (const [question, topic, line] of cases) {
  test(`V40 responds in LINE to an ordinary rephrasing of ${topic}`, async () => {
    const result = await runConversationEngine({ currentEngine: "v40", userMessage: question });
    assert.equal(result.success, true, result.message);
    assert.equal(result.data.richMenuTopic, topic);
    assert.match(result.data.replyText, line);
    assert.equal(result.data.companyId, null);
    assert.equal(state.stock.length, 0);
  });
}

test("the separate substantive answers cover narrower questions with qualifications intact", () => {
  for (const [question, pattern] of [
    ["LINE受付の事例を教えて", /個別の見積り/],
    ["活動カレンダーの事例を教えて", /中心はAIではなく/],
    ["週報の見本ある？", /架空.*顧客実績や削減時間/],
    ["週報の作り方を教えて", /事実・未完了・来週の行動/],
    ["AI案と確認済みを分けたい", /原文を変更せず/],
    ["見積書を請求書に移す二度手間は？", /表の参照/],
    ["AI契約の見直し方は？", /最近使った仕事/],
    ["お試し1番は何をする？", /本格連携は別途/],
    ["お試し2番の内容は？", /解約や変更の操作はご自身/],
    ["お試し3番はどんな内容？", /全社導入は別途/],
    ["お試しの空きはある？", /空きや日程を確約できません/],
    ["5,000円でどこまで？", /5,000円.*範囲を超える作業は別途/],
    ["5千円でどこまで？", /5,000円.*範囲を超える作業は別途/],
    ["3000円でどこまで？", /5,000円.*範囲を超える作業は別途/],
    ["相談に会社名は必要？", /会社名を出さず/],
    ["リッチメニューの一覧", /6つの入口/],
  ]) assert.match(resolveRichMenu({ userMessage: question })?.replyText || "", pattern, question);
});

test("real message path carries menu context across multiple turns and never sets a company lock", async () => {
  const userId = "rich-menu-test";
  const send = async text => {
    const r = await processMessage({ bot_id: "voice-ai-dashboard", userId, text });
    assert.ok(r.success, r.message);
    state.history = state.saved.map(row => ({ ...row, timestamp: row.timestamp || Date.now() }));
    return r.data;
  };
  assert.match((await send("栄一は何をしている人？")).replyText, /高村栄一/);
  assert.equal(state.saved.at(-1).operatorMemo, "v40-rich-menu:about");
  assert.match((await send("じゃあ実績は？")).replyText, /問い合わせ受付/);
  assert.equal(state.saved.at(-1).operatorMemo, "v40-rich-menu:cases");
  assert.match((await send("それ、うちでもできる？")).replyText, /今は、どんな問い合わせ/);
  assert.match((await send("リンクを教えて")).replyText, /sponsor-page\/ai\/cases\.html/);
  assert.equal(state.saved.every(row => row.companyId === ""), true);
  assert.match((await send("オーダースーツ金井の駐車場は？")).replyText, /専用駐車場はありません/);
  assert.equal(state.saved.at(-1).companyId, "kanai_suit");
});

test("trial asks for scope without switching to ordinary company fees", async () => {
  const result = await runConversationEngine({ currentEngine: "v40", userMessage: "業務自動化のお試しはいくら？" });
  assert.match(result.data.replyText, /5,000円（税込）/);
  assert.equal(result.data.richMenuTopic, "trial");

  const past = [{ sourceType: "ai_reply", operatorMemo: "v40-rich-menu:trial", timestamp: Date.now() }];
  const next = await runConversationEngine({ currentEngine: "v40", userMessage: "いくら？", conversationHistory: past });
  assert.match(next.data.replyText, /範囲.*別途/);
});

test("only a recent, last tagged AI reply continues a menu topic", () => {
  const now = 2_000_000;
  const tagged = { sourceType: "ai_reply", operatorMemo: "v40-rich-menu:trial", timestamp: now - 100 };
  assert.equal(previousTopic([tagged], now), "trial");
  assert.equal(previousTopic([tagged], now + 40 * 60000), "");
  assert.equal(previousTopic([tagged, { sourceType: "user_message", text: "別件です" }], now), "");
  assert.equal(previousTopic([{ ...tagged, sourceType: "admin_message" }], now), "");
  assert.equal(resolveRichMenu({ userMessage: "料金は？", conversationHistory: [], now }), null);
  assert.equal(resolveRichMenu({ userMessage: "今日の天気は？", conversationHistory: [tagged], now }), null);
});

test("concrete consultation, company answer, common FAQ, and older engines retain their behavior", async () => {
  const ask = (text, currentEngine = "v40") => runConversationEngine({ userMessage: text, currentEngine });
  assert.equal((await ask(exact)).data.companyId, "takamura_ai");
  assert.equal((await ask(law)).data.companyId, "ikeda_law");
  assert.equal((await ask("オーダースーツ金井の駐車場は？")).data.companyId, "kanai_suit");
  state.commonFaq = [{ company_id: "common", normalized_question: "このLINEで何が聞ける？", answer_text: "共通FAQです。", status: "active" }];
  assert.equal((await ask("このLINEで何が聞ける？")).data.replyText, "共通FAQです。");
  assert.equal((await ask("栄一について詳しく教えて", "v35")).data.richMenuTopic, undefined);
});

test("all six menu replies reach the LINE webhook response, including the consultation shortcut", async () => {
  const { handleEvent } = require("../line/handler");
  for (const [i, [question, topic, pattern]] of cases.entries()) {
    const id = "menu-webhook-" + i;
    await handleEvent({ type: "message", replyToken: id, webhookEventId: id, timestamp: Date.now(),
      source: { type: "user", userId: id }, message: { type: "text", text: question } });
    assert.equal(state.line.at(-1).token, id);
    assert.match(state.line.at(-1).messages[0].text, pattern);
    assert.equal(state.saved.at(-1).operatorMemo, "v40-rich-menu:" + topic);
  }
});

test("V40 continues work AI consultation through three real webhook turns", async () => {
  const { handleEvent } = require("../line/handler");
  const userId = "work-ai-consultation";
  const turns = [
    ["仕事のAI活用について相談したい", /仕事でのAI活用.*いちばん手間/],
    ["どんなサービスがある？", /見積書から請求書への転記.*報告書.*問い合わせ/],
    ["効率化", /仕事の効率化ですね.*今いちばん時間がかかっている作業/],
    ["このLINEで何が聞ける？", /共通FAQです/],
    ["オーダースーツ金井の駐車場は？", /専用駐車場はありません/],
  ];
  state.commonFaq = [
    { company_id: "common", normalized_question: turns[0][0], answer_text: "一般FAQです。", status: "active" },
    { company_id: "common", normalized_question: turns[3][0], answer_text: "共通FAQです。", status: "active" },
  ];

  for (const [i, [question, pattern]] of turns.entries()) {
    const id = userId + "-" + i;
    await handleEvent({ type: "message", replyToken: id, webhookEventId: id, timestamp: Date.now(),
      source: { type: "user", userId }, message: { type: "text", text: question } });
    assert.equal(state.line.at(-1)?.token, id);
    assert.match(state.line.at(-1).messages[0].text, pattern, question);
    if (i < 3) {
      assert.equal(state.saved.at(-1).operatorMemo, "v40-rich-menu:workAiConsult");
      assert.equal(state.saved.at(-1).companyId, "");
      assert.equal(state.stock.length, 0);
    }
    // The real history service adds a timestamp when the caller omits it.
    state.history = state.saved.map(row => ({ ...row, timestamp: row.timestamp || Date.now() }));
  }
  assert.equal(state.saved.at(-1).companyId, "kanai_suit");
});

test("work AI follow-ups support rephrasing but do not revive stale or interrupted context", () => {
  const now = 2_000_000;
  const tagged = { sourceType: "ai_reply", operatorMemo: "v40-rich-menu:workAiConsult", timestamp: now - 100 };
  const ask = (userMessage, conversationHistory = [tagged], time = now) =>
    resolveRichMenu({ userMessage, conversationHistory, now: time });
  for (const question of ["仕事のAI活用について相談したいです。", "業務にAIを取り入れたいです", "AIを仕事に活かしたくて相談したい"]) {
    assert.equal(ask(question, [])?.richMenuTopic, "workAiConsult", question);
  }
  assert.match(ask("どんなことが出来るの？あるいはサービスがあるの？")?.replyText || "", /転記/);
  assert.match(ask("テーマは、効率化")?.replyText || "", /効率化ですね/);
  assert.equal(ask("効率化", []), null);
  assert.equal(ask("どんなサービスがある？", [tagged], now + 31 * 60000), null);
  assert.equal(ask("効率化", [tagged, { sourceType: "admin_message" }]), null);
  assert.equal(ask("効率化", [tagged, { sourceType: "ai_reply", operatorMemo: "" }]), null);
  assert.equal(ask("池田法律相談のサービスは？"), null);
  assert.equal(ask("仕事のAI活用について相談したいわけではない", []), null);
  assert.equal(ask("お試しはいくら？")?.richMenuTopic, "trial");
});
