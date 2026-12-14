"use strict";

const assert = require("node:assert/strict");
const { beforeEach, test } = require("node:test");
const { exact, law, state } = require("./automation-intake-fixture");
const { processMessage } = require("../services/messageService");
const { handleEvent } = require("../line/handler");
const { findCompaniesForAi } = require("../services/companyService");
const { getCommandState, setCurrentEngine, setCurrentTheme, setPendingThemeConfirm } =
  require("../services/commandStateService");

const botId = "voice-ai-dashboard";
delete process.env.BOT_ID;

beforeEach(() => {
  for (const key of Object.keys(state)) state[key] = [];
});

async function send(userId, text) {
  const result = await processMessage({ bot_id: botId, userId, text });
  assert.equal(result.success, true, result.message);
  return result.data;
}

async function commandState(userId) {
  return (await getCommandState({ botId, userId })).data;
}

function assertNoExternalRouting() {
  assert.deepEqual([state.ai.length, state.wiki.length, state.stock.length], [0, 0, 0]);
}

function assertAutomation(result) {
  assert.equal(result.companyId, "takamura_ai");
  assert.match(result.replyText, /業務自動化のご相談として受け付けます/);
  assert.match(result.replyText, /高村の業務自動化相談/);
  assert.doesNotMatch(result.replyText, /池田法律|法律相談/);
  assert.deepEqual(state.saved.slice(-2).map(row => [row.sourceType, row.companyId]), [
    ["user_message", "takamura_ai"],
    ["ai_reply", "takamura_ai"],
  ]);
}

test("the generic token 相談 no longer manufactures company evidence", async () => {
  assert.deepEqual(await findCompaniesForAi(exact), []);
  assert.deepEqual(await findCompaniesForAi("相談したい"), []);
  assert.equal((await findCompaniesForAi(law))[0].company_id, "ikeda_law");
});

for (const engine of ["v35", "v37", "v381"]) {
  test(`${engine}: same message goes to Takamura regardless of prior company`, async () => {
    const userId = `fresh-${engine}`;
    await setCurrentEngine({ botId, userId, engine });
    for (const previous of ["", "kanai_suit", "ikeda_law"]) {
      state.history = [
        { source_type: "ai_reply", ai_reply: "過去の回答", company_id: previous },
        { source_type: "ai_reply", ai_reply: "OFFです。AI会話は停止中です。", company_id: "" },
      ];
      assertAutomation(await send(userId, exact));
    }
    assert.equal((await commandState(userId)).currentTheme, "");
    assertNoExternalRouting();
  });

  test(`${engine}: clear Ikeda consultation keeps the existing legal route`, async () => {
    const userId = `legal-${engine}`;
    await setCurrentEngine({ botId, userId, engine });
    const result = await send(userId, law);
    assert.equal(result.companyId, "ikeda_law");
    assert.match(result.replyText, /池田法律相談として受け付けます/);
    assert.equal((await commandState(userId)).currentTheme, "");
    assert.equal(state.saved.at(-1).companyId, "ikeda_law");
  });

  test(`${engine}: ambiguous consultation asks a neutral question even with Ikeda history`, async () => {
    const userId = `ambiguous-${engine}`;
    await setCurrentEngine({ botId, userId, engine });
    state.history = [{ source_type: "ai_reply", ai_reply: "以前の回答", company_id: "ikeda_law" }];
    for (const text of ["相談したい", "少し相談したいです"]) {
      const result = await send(userId, text);
      assert.equal(result.companyId, "");
      assert.match(result.replyText, /どのような内容/);
      assert.doesNotMatch(result.replyText, /法律相談|池田/);
    }
    assertNoExternalRouting();
  });

  test(`${engine}: manual Ikeda lock requires consent and replays the original after yes`, async () => {
    const userId = `switch-${engine}`;
    await setCurrentEngine({ botId, userId, engine });
    await setCurrentTheme({ botId, userId, companyId: "ikeda_law" });
    for (const text of [exact, exact + " 毎回1件です。"]) {
      const prompt = await send(userId, text);
      assert.match(prompt.replyText, /切り替えて/);
      assert.doesNotMatch(prompt.replyText, /法律相談|池田/);
      assert.equal(prompt.companyId, "");
      assert.equal(state.saved.at(-1).companyId, "");
      assert.equal((await commandState(userId)).currentTheme, "ikeda_law");
    }
    assert.match((await send(userId, "いいえ")).replyText, /切り替えません/);
    assert.equal((await commandState(userId)).currentTheme, "ikeda_law");
    assert.equal((await commandState(userId)).pendingThemeConfirm, null);
    await send(userId, exact);
    assertAutomation(await send(userId, "はい"));
    assert.equal(state.saved.at(-2).userMessage, exact);
    assert.equal((await commandState(userId)).currentTheme, "takamura_ai");
    assert.equal((await commandState(userId)).pendingThemeConfirm, null);
    assertNoExternalRouting();
  });
}

test("older legal prompts cannot intercept automation or a generic question", async () => {
  const userId = "pending-old";
  await setCurrentEngine({ botId, userId, engine: "v35" });
  await setPendingThemeConfirm({ botId, userId, pendingThemeConfirm: { candidates: [
    { companyId: "ikeda_law", displayName: "池田法律相談" },
  ] } });
  assert.equal((await send(userId, "相談したい")).companyId, "");
  assertAutomation(await send(userId, exact));
  assert.equal((await commandState(userId)).pendingThemeConfirm, null);
  assertNoExternalRouting();
});

test("OFF remains OFF even for the concrete automation message", async () => {
  const userId = "still-off";
  await setCurrentEngine({ botId, userId, engine: "off" });
  await setCurrentTheme({ botId, userId, companyId: "ikeda_law" });
  const result = await send(userId, exact);
  assert.match(result.replyText, /停止中/);
  assert.equal(result.companyId, "");
  assert.equal((await commandState(userId)).pendingThemeConfirm, null);
  assertNoExternalRouting();
});

test("synthetic LINE webhook sends the Takamura reply and records both IDs", async () => {
  await handleEvent({ type: "message", replyToken: "fixture-only", source: { userId: "line-fixture" },
    message: { type: "text", text: exact } });
  assert.equal(state.line.length, 1);
  assertAutomation({ companyId: state.saved.at(-1).companyId, replyText: state.line[0].messages[0].text });
  assertNoExternalRouting();
});

const commonInvoiceContext = "請求書をExcelに手入力しています。";
const intentCases = [
  ["same words: reduce data entry", commonInvoiceContext + "この入力作業を減らしたいです。", "takamura_ai"],
  ["same words: unpaid invoice", commonInvoiceContext + "取引先が代金を払ってくれません。どうしたらいいですか？", "ikeda_law"],
  ["same words: both goals", commonInvoiceContext + "この入力作業を減らしたいです。取引先が代金を払ってくれません。どうしたらいいですか？", "", /どちらから始めますか/],
  ["contract review in addition to admin", "契約書の内容をExcelに転記しています。契約内容も見てもらえますか", "", /どちらから始めますか/],
  ["contract issue rather than admin", commonInvoiceContext + "契約を解除して違約金を請求できますか？", "ikeda_law"],
  ["office task without legal request", "契約書の管理に使うExcelへの転記を自動化したいです", "takamura_ai"],
  ["law office is context, not purpose", "法律相談の受付作業を自動化したいです", "takamura_ai"],
  ["seek an attorney rather than changing office work", "請求書をExcelに転記しています。弁護士に相談できますか？", "ikeda_law"],
  ["explicit automation paraphrase", "各表の数字を毎週転記する作業を自動化したいです", "takamura_ai"],
  ["explicitly asks about both topics", "業務自動化と離婚の法律相談をしたいです", "", /どちらから始めますか/],
  ["explicitly excludes automation", "自動化ではなく、取引先が代金を払ってくれない件を相談したいです", "ikeda_law"],
  ["explicitly excludes a legal consultation", "法律相談ではなく、Excelへの転記を自動化したいです。", "takamura_ai"],
  ["no legal keyword: payment has not arrived", "取引先が代金を払ってくれません。", "ikeda_law"],
  ["no legal keyword: termination", "会社から突然クビと言われました。どうしたらいいですか？", "ikeda_law"],
  ["no legal keyword: support payments", "養育費が支払われず困っています", "ikeda_law"],
  ["ambiguous despite past context", "忙しいので相談したいです", "", /どのような内容/],
];

for (const engine of ["v35", "v37", "v381"]) {
  for (const [name, input, expected, prompt] of intentCases) {
    test(`${engine}: ${name}`, async () => {
      const userId = `intent-${engine}-${name}`;
      await setCurrentEngine({ botId, userId, engine });
      for (const previous of ["", "ikeda_law", "kanai_suit"]) {
        state.history = [{ source_type: "ai_reply", ai_reply: "以前の回答", company_id: previous }];
        const result = await send(userId, input);
        assert.equal(result.companyId, expected);
        assert.deepEqual(state.saved.slice(-2).map(row => row.companyId), [expected, expected]);
        if (prompt) {
          assert.match(result.replyText, prompt);
          assert.equal((result.replyText.match(/？/g) || []).length, 1);
          assert.doesNotMatch(result.replyText, /として受け付けます/);
        }
        assert.equal((await commandState(userId)).currentTheme, "");
      }
      assertNoExternalRouting();
    });
  }

  test(`${engine}: an explicit legal goal needs consent before replacing a Takamura lock`, async () => {
    const userId = `reverse-switch-${engine}`;
    await setCurrentEngine({ botId, userId, engine });
    await setCurrentTheme({ botId, userId, companyId: "takamura_ai" });
    const text = commonInvoiceContext + "取引先が代金を払ってくれません。";
    const first = await send(userId, text);
    assert.equal(first.companyId, "");
    assert.match(first.replyText, /池田法律相談に切り替えて/);
    assert.equal((await commandState(userId)).currentTheme, "takamura_ai");
    const accepted = await send(userId, "はい");
    assert.equal(accepted.companyId, "ikeda_law");
    assert.equal(state.saved.at(-2).userMessage, text);
    assert.equal((await commandState(userId)).currentTheme, "ikeda_law");
    assertNoExternalRouting();
  });

  test(`${engine}: a mixed request does not choose a company or change a locked theme`, async () => {
    const userId = `mixed-${engine}`;
    await setCurrentEngine({ botId, userId, engine });
    await setCurrentTheme({ botId, userId, companyId: "ikeda_law" });
    const first = await send(userId, commonInvoiceContext + "入力作業を減らしたいです。代金を払ってくれません。");
    assert.equal(first.companyId, "");
    assert.match(first.replyText, /どちらから始めますか/);
    assert.equal((await commandState(userId)).currentTheme, "ikeda_law");
    assert.equal((await commandState(userId)).pendingThemeConfirm, null);
    assert.equal((await send(userId, "法律相談からお願いします")).companyId, "ikeda_law");
    assertNoExternalRouting();
  });
}
