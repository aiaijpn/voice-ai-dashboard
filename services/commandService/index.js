"use strict";

const { success, fail } = require("../../utils/serviceResponse");
const { parseCommand } = require("./parseCommand");
const { DEFAULT_CONVERSATION_ENGINE, noThemeLock } = require("../conversationEngine/defaults");
const { normalizeCompanyId } = require("../company/companyIdNormalizer");
const {
  getCompaniesForFixedTheme,
  getCompanyById,
} = require("../company/companyMasterReader");
const {
  getCommandState,
  setCurrentEngine,
  setCurrentTheme,
} = require("../commandStateService");

const V40_THEME_DISABLED = "V40ではテーマ固定を使いません。会社名や相談内容をそのまま送ってください。";
const THEME_COMMANDS = new Set([
  "show_theme", "show_theme_list", "request_clear_theme", "clear_theme", "lock_current_theme", "set_theme",
]);

const STATIC_THEME_ALIAS_MAP = {
  "金井": "kanai_suit",
  "スーツ金井": "kanai_suit",
  "オーダースーツ金井": "kanai_suit",
  "池田": "ikeda_law",
  "池田法律": "ikeda_law",
  "池田法律相談": "ikeda_law",
};

const STATIC_THEME_LABEL_MAP = {
  kanai_suit: "オーダースーツ金井",
  ikeda_law: "池田法律相談",
};

function toSafeString(value) {
  if (value === null || value === undefined) {
    return "";
  }

  return String(value).trim();
}

function normalizeThemeName(value = "") {
  return toSafeString(value).replace(/[ 　]+/g, "").toLowerCase();
}

function buildThemeCandidateNames(company = {}) {
  return Array.from(
    new Set(
      [
        company.displayName,
        company.shortName,
        company.name,
        ...(Array.isArray(company.aliases) ? company.aliases : []),
      ]
        .map((item) => toSafeString(item))
        .filter(Boolean)
    )
  );
}

function isThemeNameMatch(themeName = "", company = {}) {
  const normalizedInput = normalizeThemeName(themeName);

  if (!normalizedInput) {
    return false;
  }

  const candidates = buildThemeCandidateNames(company);

  return candidates.some((candidate) => {
    const normalizedCandidate = normalizeThemeName(candidate);

    if (!normalizedCandidate) {
      return false;
    }

    return (
      normalizedCandidate === normalizedInput ||
      normalizedCandidate.includes(normalizedInput) ||
      normalizedInput.includes(normalizedCandidate)
    );
  });
}

async function getFixedThemeCompaniesSafe() {
  try {
    return await getCompaniesForFixedTheme();
  } catch (_error) {
    return [];
  }
}

async function getThemeLabel(companyId = "") {
  const normalizedCompanyId = normalizeCompanyId(companyId);

  if (!normalizedCompanyId) {
    return "なし";
  }

  try {
    const company = await getCompanyById(normalizedCompanyId);

    if (company?.displayName) {
      return company.displayName;
    }
  } catch (_error) {
    // Fall back to the static label map when the reader is unavailable.
  }

  return STATIC_THEME_LABEL_MAP[normalizedCompanyId] || "なし";
}

async function buildStateReply(state = {}) {
  const engine = String(state.currentEngine || DEFAULT_CONVERSATION_ENGINE).toUpperCase();
  if (noThemeLock(engine.toLowerCase())) {
    return `【現在の状態】\n・エンジン: ${engine}\n・テーマ固定: 無効（会話の流れから判定）`;
  }
  const theme = state.currentTheme
    ? await getThemeLabel(state.currentTheme)
    : "なし";

  return [
    "【現在の状態】",
    `・エンジン: ${engine}`,
    `・テーマ固定: ${theme}`,
  ].join("\n");
}

function buildCommandListReply(currentEngine = "") {
  if (noThemeLock(currentEngine)) {
    return [
      "【コマンド一覧】",
      "・＊コマンド: この一覧を表示",
      "・＊使い方: 使い方を表示",
      "・＊状態: 現在の設定を表示",
      "",
      buildEngineListReply(),
    ].join("\n");
  }
  return [
    "【コマンド一覧】",
    "",
    "■ 基本",
    "・＊コマンド: この一覧を表示",
    "・＊使い方: 使い方を表示",
    "・＊状態: 現在の設定を表示",
    "・＊テーマ: 現在の固定テーマを表示",
    "",
    "■ エンジン",
    "・＊エンジン: エンジン一覧",
    "・＊V37: 安全ガード型エンジン",
    "・＊V381: テーマ固定wiki判定エンジン",
    "・＊V40: テーマ固定なし・会話の流れで判定",
    "・＊V50: AIが直前の文脈から会話を組み立てる",
    "・＊V51: 相談の要点を確認して栄一さんへLINEで送る",
    "・＊V53: 業務改善相談とLINE受信保護",
    "・＊V52: 業務改善との関係が不明なら聞き取る",
    "・＊通常: 従来のV35へ切替",
    "",
    "■ テーマ固定",
    "・＊テーマ一覧: 固定可能テーマ一覧",
    "・＊固定 金井: 金井に固定",
    "・＊固定 池田: 池田法律に固定",
    "・＊解除: テーマ固定解除の確認",
    "・＊解除する: テーマ固定を解除",
    "",
    "まずは「＊状態」で現在設定を確認できます。",
  ].join("\n");
}

function buildUsageReply(currentEngine = "") {
  if (noThemeLock(currentEngine)) {
    return [
      `【${currentEngine.toUpperCase()}の使い方】`,
      "相談内容をそのまま送ってください。",
      "続けて聞くときは「駐車場は？」のように質問できます。",
      "話題を変えるときは会社名や新しい相談内容を送ってください。",
      "エンジンの確認は「＊状態」です。",
    ].join("\n");
  }
  return [
    "【使い方】",
    "",
    "通常の会話はそのまま送ってください。",
    "",
    "コマンドを使うときは、先頭に ＊ を付けます。",
    "",
    "例:",
    "・＊状態",
    "・＊テーマ一覧",
    "・＊固定 金井",
    "・＊解除",
    "",
    "現在のおすすめ手順:",
    "1. ＊V381",
    "2. ＊固定 金井",
    "3. 質問する",
    "4. ＊状態 で確認する",
  ].join("\n");
}

async function buildThemeListReply() {
  const companies = await getFixedThemeCompaniesSafe();

  if (companies.length > 0) {
    const lines = companies
      .map((company) => {
        const shortName = toSafeString(company.shortName) || company.displayName;
        return `・${shortName}: ${company.displayName}`;
      })
      .filter(Boolean);

    return [
      "【固定可能テーマ一覧】",
      "",
      ...lines,
    ].join("\n");
  }

  return [
    "【固定可能テーマ一覧】",
    "",
    "・金井: オーダースーツ金井",
    "・池田: 池田法律相談",
    "",
    "例:",
    "＊固定 金井",
    "＊固定 池田",
  ].join("\n");
}

function buildEngineListReply() {
  return [
    "【エンジン一覧】",
    "",
    "・＊V37: 安全ガード型エンジン",
    "・＊V381: テーマ固定wiki判定エンジン",
    "・＊V40: テーマ固定なし・会話の流れで判定",
    "・＊V50: AIが直前の文脈から会話を組み立てる",
    "・＊V51: 相談の要点を確認して栄一さんへLINEで送る",
    "・＊V53: 業務改善相談とLINE受信保護",
    "・＊V52: 業務改善との関係が不明なら聞き取る",
    "・＊通常: 従来のV35へ切替",
    "・＊OFF: AI応答停止",
    "",
    "現在の状態は「＊状態」で確認できます。",
  ].join("\n");
}

async function buildShowThemeReply(state = {}) {
  const theme = state.currentTheme
    ? await getThemeLabel(state.currentTheme)
    : "なし";

  return `現在のテーマ固定: ${theme}`;
}

async function resolveThemeNameToCompanyId(themeName = "") {
  const safeThemeName = toSafeString(themeName);

  if (!safeThemeName) {
    return "";
  }

  const companies = await getFixedThemeCompaniesSafe();
  const matchedCompany = companies.find((company) =>
    isThemeNameMatch(safeThemeName, company)
  );

  if (matchedCompany?.companyId) {
    return normalizeCompanyId(matchedCompany.companyId);
  }

  return normalizeCompanyId(STATIC_THEME_ALIAS_MAP[safeThemeName] || "");
}

async function executeCommand({ botId, userId, text, allowEngineSwitch = true }) {
  const command = parseCommand(text);

  if (!command) {
    return success(
      {
        handled: false,
      },
      "not command"
    );
  }

  let currentEngine = "";
  if (THEME_COMMANDS.has(command.type) || ["show_command_list", "show_usage"].includes(command.type)) {
    const result = await getCommandState({ botId, userId });
    if (!result.success && THEME_COMMANDS.has(command.type)) {
      return success({ handled: true, replyText: "現在の設定を確認できませんでした。もう一度お試しください。" }, "state unavailable");
    }
    currentEngine = allowEngineSwitch ? result.data?.currentEngine || "" : DEFAULT_CONVERSATION_ENGINE;
    if (noThemeLock(currentEngine) && THEME_COMMANDS.has(command.type)) {
      return success({ handled: true, replyText: V40_THEME_DISABLED }, "theme commands disabled");
    }
  }

  if (command.type === "show_command_list") {
    return success(
      {
        handled: true,
        replyText: buildCommandListReply(currentEngine),
      },
      "command list shown"
    );
  }

  if (command.type === "show_usage") {
    return success(
      {
        handled: true,
        replyText: buildUsageReply(currentEngine),
      },
      "usage shown"
    );
  }

  if (command.type === "show_state") {
    const stateResult = await getCommandState({ botId, userId });

    if (!stateResult.success) {
      return fail(stateResult.message, stateResult.data || null);
    }

    return success(
      {
        handled: true,
        replyText: await buildStateReply(allowEngineSwitch ? stateResult.data : {
          ...stateResult.data, currentEngine: DEFAULT_CONVERSATION_ENGINE, currentTheme: "",
        }),
      },
      "state shown"
    );
  }

  if (command.type === "show_theme") {
    const stateResult = await getCommandState({ botId, userId });

    if (!stateResult.success) {
      return fail(stateResult.message, stateResult.data || null);
    }

    return success(
      {
        handled: true,
        replyText: await buildShowThemeReply(stateResult.data),
      },
      "theme shown"
    );
  }

  if (command.type === "show_theme_list") {
    return success(
      {
        handled: true,
        replyText: await buildThemeListReply(),
      },
      "theme list shown"
    );
  }

  if (command.type === "show_engine_list") {
    return success(
      {
        handled: true,
        replyText: buildEngineListReply(),
      },
      "engine list shown"
    );
  }

  if (command.type === "set_engine") {
    if (!allowEngineSwitch) {
      return success({ handled: true, replyText: "会話モードの切替は管理者のみ利用できます。" }, "engine switch restricted");
    }
    const switched = await setCurrentEngine({
      botId,
      userId,
      engine: command.engine,
    });

    if (!switched.success) {
      return success({ handled: true, replyText: "エンジンを切り替えられませんでした。もう一度お試しください。" }, "engine switch failed");
    }

    return success(
      {
        handled: true,
        replyText: command.engine === "v40"
          ? "V40 に切り替えました。テーマ固定は使わず、ここからの会話をもとに話題を判断します。"
          : `${command.engine.toUpperCase()} に切り替えました。`,
      },
      "engine switched"
    );
  }

  if (command.type === "request_clear_theme") {
    return success(
      {
        handled: true,
        replyText: [
          "テーマ固定を解除しますか？",
          "解除する場合は「＊解除する」と入力してください。",
        ].join("\n"),
      },
      "clear theme requested"
    );
  }

  if (command.type === "clear_theme") {
    await setCurrentTheme({
      botId,
      userId,
      companyId: "",
    });

    return success(
      {
        handled: true,
        replyText: "テーマ固定を解除しました。",
      },
      "theme cleared"
    );
  }

  if (command.type === "lock_current_theme") {
    return success(
      {
        handled: true,
        replyText: [
          "現在テーマの自動固定は未実装です。",
          "固定する場合は、次のように入力してください。",
          "",
          "例:",
          "＊固定 金井",
          "＊固定 池田",
        ].join("\n"),
      },
      "lock current theme not implemented"
    );
  }

  if (command.type === "set_theme") {
    const companyId = await resolveThemeNameToCompanyId(command.themeName);

    if (!companyId) {
      return success(
        {
          handled: true,
          replyText: `テーマ「${command.themeName}」は未対応です。`,
        },
        "theme not found"
      );
    }

    await setCurrentTheme({
      botId,
      userId,
      companyId,
    });

    return success(
      {
        handled: true,
        replyText: `テーマを「${await getThemeLabel(companyId)}」に固定しました。`,
      },
      "theme set"
    );
  }

  return success(
    {
      handled: false,
    },
    "not handled"
  );
}

module.exports = {
  executeCommand,
  buildStateReply,
  buildShowThemeReply,
  buildThemeListReply,
  getThemeLabel,
  resolveThemeNameToCompanyId,
};
