"use strict";

/**
 * companyWikiService
 *
 * 役割:
 * - Google Sheets の company_wiki シートを読む
 * - company_id + normalized_question で wiki回答を探す
 *
 * 方針:
 * - V3.2 / V3.4 最小実装
 * - まずは完全一致のみ
 * - あいまい検索はしない
 * - normalized_question が空なら question_pattern を代替利用する
 */

const { google } = require("googleapis");
const { resolveFaqIntent } = require("./faqIntentResolver");
const { normalizeText } = require("../utils/textMatch");

const SPREADSHEET_ID = String(process.env.SPREADSHEET_ID || "").trim();
const COMPANY_WIKI_SHEET_NAME = "company_wiki";

/**
 * Google Sheets client 作成
 *
 * @returns {import("googleapis").sheets_v4.Sheets}
 */
function createSheetsClient() {
  const fs = require("fs");
  const path = require("path");

  const filePath = String(process.env.GOOGLE_SERVICE_ACCOUNT_FILE || "").trim();
  const rawJson = String(process.env.GOOGLE_SERVICE_ACCOUNT_JSON || "").trim();

  let credentials = null;

  if (filePath) {
    const resolvedPath = path.resolve(process.cwd(), filePath);

    if (!fs.existsSync(resolvedPath)) {
      throw new Error(
        `companyWikiService.createSheetsClient: service account file not found: ${resolvedPath}`
      );
    }

    const fileRaw = fs.readFileSync(resolvedPath, "utf8");
    credentials = JSON.parse(fileRaw);
  } else if (rawJson) {
    try {
      credentials = JSON.parse(rawJson);
    } catch (error) {
      throw new Error(
        `companyWikiService.createSheetsClient: invalid GOOGLE_SERVICE_ACCOUNT_JSON: ${error.message}`
      );
    }
  } else {
    throw new Error(
      "companyWikiService.createSheetsClient: GOOGLE_SERVICE_ACCOUNT_FILE or GOOGLE_SERVICE_ACCOUNT_JSON is required"
    );
  }

  const auth = new google.auth.GoogleAuth({
    credentials,
    scopes: ["https://www.googleapis.com/auth/spreadsheets.readonly"],
  });

  return google.sheets({
    version: "v4",
    auth,
  });
}

/**
 * Sheets 1行を wikiオブジェクトへ変換
 *
 * 列順:
 * 0: company_id
 * 1: company_name
 * 2: question_pattern
 * 3: normalized_question
 * 4: answer_text
 * 5: status
 * 6: created_at
 * 7: updated_at
 *
 * @param {Array} row
 * @returns {Object}
 */
function mapRowToWikiItem(row = []) {
  return {
    company_id: row[0] || "",
    company_name: row[1] || "",
    question_pattern: row[2] || "",
    normalized_question: row[3] || "",
    answer_text: row[4] || "",
    status: row[5] || "",
    created_at: row[6] || "",
    updated_at: row[7] || "",
  };
}

/**
 * Sheets上の比較用質問キーを作る
 *
 * 優先順位:
 * 1. normalized_question
 * 2. question_pattern
 *
 * @param {Object} item
 * @returns {string}
 */
function getWikiMatchQuestion(item = {}) {
  const normalizedQuestion = normalizeText(item.normalized_question);
  if (normalizedQuestion) {
    return normalizedQuestion;
  }

  return normalizeText(item.question_pattern);
}

function isWikiNearMatch(userQuestion = "", item = {}) {
  const normalizedUserQuestion = normalizeText(userQuestion);
  const normalizedQuestion = normalizeText(item.normalized_question);
  const questionPattern = normalizeText(item.question_pattern);

  if (!normalizedUserQuestion) {
    return false;
  }

  return (
    (normalizedQuestion &&
      (normalizedQuestion.includes(normalizedUserQuestion) ||
        normalizedUserQuestion.includes(normalizedQuestion))) ||
    (questionPattern &&
      (questionPattern.includes(normalizedUserQuestion) ||
        normalizedUserQuestion.includes(questionPattern)))
  );
}

function isActiveCompanyWikiAnswer(item = {}, companyId = "") {
  return (
    item.status === "active" &&
    item.company_id === companyId &&
    Boolean(String(item.answer_text || "").trim())
  );
}

function getWikiItemFaqKey(item = {}) {
  const resolved = resolveFaqIntent(item.normalized_question || "");

  if (!resolved.matched) {
    return "";
  }

  return resolved.faqKey;
}

function pickFaqKeyCandidate(candidates = []) {
  if (candidates.length === 0) {
    return null;
  }

  const answerTexts = new Set(
    candidates
      .map((item) => String(item.answer_text || "").trim())
      .filter(Boolean)
  );

  if (answerTexts.size !== 1) {
    return null;
  }

  return candidates[0];
}

/**
 * company_wiki 全件取得
 *
 * @returns {Promise<Array>}
 */
async function readWikiRows(columns) {
  if (!SPREADSHEET_ID) {
    throw new Error(
      "companyWikiService.getAllCompanyWikiItems: SPREADSHEET_ID is required"
    );
  }

  const sheets = createSheetsClient();

  const response = await sheets.spreadsheets.values.get({
    spreadsheetId: SPREADSHEET_ID,
    range: `${COMPANY_WIKI_SHEET_NAME}!${columns}`,
  });

  return Array.isArray(response?.data?.values) ? response.data.values.slice(1) : [];
}

async function getAllCompanyWikiItems() {
  return (await readWikiRows("A:H")).map(mapRowToWikiItem);
}

// V40 reads the existing company Wiki and the common block in one Sheets call.
async function readV40WikiItems() {
  const rows = await readWikiRows("A:O");
  return {
    companyItems: rows.filter((row) => String(row[0] || "").trim())
      .map((row) => mapRowToWikiItem(row.slice(0, 8))),
    commonItems: rows.filter((row) => row[9] === "common")
      .map((row) => mapRowToWikiItem(row.slice(9, 15))),
  };
}

/**
 * company_id + normalized_question で wiki回答を探す
 *
 * 条件:
 * - status === "active"
 * - company_id 一致
 * - normalized_question 完全一致
 * - ただし normalized_question が空なら question_pattern を代替利用
 *
 * @param {Object} params
 * @param {string} params.companyId
 * @param {string} params.userQuestion
 * @param {string} [params.faqKey]
 * @returns {Promise<{found:boolean,item:Object|null}>}
 */
async function findCompanyWikiAnswer({
  companyId = "",
  userQuestion = "",
  faqKey = "",
  wikiItems,
}) {
  const safeCompanyId = String(companyId || "").trim();
  const normalizedQuestion = normalizeText(userQuestion);
  const safeFaqKey = String(faqKey || "").trim();

  if (!safeCompanyId || (!normalizedQuestion && !safeFaqKey)) {
    return {
      found: false,
      item: null,
    };
  }

  const items = wikiItems ?? await getAllCompanyWikiItems();

  if (safeFaqKey) {
    const faqKeyCandidates = items.filter((item) => {
      return (
        isActiveCompanyWikiAnswer(item, safeCompanyId) &&
        getWikiItemFaqKey(item) === safeFaqKey
      );
    });
    const faqKeyMatched = pickFaqKeyCandidate(faqKeyCandidates);

    if (faqKeyMatched) {
      return {
        found: true,
        item: faqKeyMatched,
      };
    }
  }

  if (!normalizedQuestion) {
    return {
      found: false,
      item: null,
    };
  }

  const matched = items.find((item) => {
    const wikiMatchQuestion = getWikiMatchQuestion(item);

    return (
      item.status === "active" &&
      item.company_id === safeCompanyId &&
      wikiMatchQuestion === normalizedQuestion
    );
  });

  if (!matched) {
    const fallbackCandidates = items.filter((item) => {
      return (
        item.status === "active" &&
        item.company_id === safeCompanyId &&
        String(item.answer_text || "").trim() &&
        isWikiNearMatch(normalizedQuestion, item)
      );
    });

    if (fallbackCandidates.length === 1) {
      return {
        found: true,
        item: fallbackCandidates[0],
      };
    }

    return {
      found: false,
      item: null,
    };
  }

  return {
    found: true,
    item: matched,
  };
}

module.exports = {
  COMPANY_WIKI_SHEET_NAME,
  mapRowToWikiItem,
  getWikiMatchQuestion,
  isWikiNearMatch,
  getAllCompanyWikiItems,
  readV40WikiItems,
  findCompanyWikiAnswer,
};
