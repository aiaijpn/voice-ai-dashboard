"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const path = require.resolve("googleapis");
const ranges = [];
const matrix = [
  ["company_id", "company_name", "question_pattern", "normalized_question", "answer_text", "status", "", "", "", "company_id"],
  ["kanai_suit", "金井", "駐車場", "駐車場", "専用駐車場はありません。", "active", "", "", "", "common", "共通FAQ", "このLINEはAI？", "このLINEはAI？", "はい。", "draft"],
  ["", "", "", "", "", "", "", "", "", "common", "共通FAQ", "質問できますか？", "質問できますか？", "はい。", "active"],
];
process.env.SPREADSHEET_ID = "offline-fixture";
process.env.GOOGLE_SERVICE_ACCOUNT_JSON = "{}";
delete process.env.GOOGLE_SERVICE_ACCOUNT_FILE;
require.cache[path] = {
  id: path, filename: path, loaded: true,
  exports: { google: {
    auth: { GoogleAuth: class {} },
    sheets: () => ({ spreadsheets: { values: { get: async ({ range }) => {
      ranges.push(range);
      return { data: { values: range.endsWith("A:H") ? matrix.slice(0, 2).map(row => row.slice(0, 8)) : matrix } };
    } } } }),
  } },
};
const { getAllCompanyWikiItems, readV40WikiItems, findCompanyWikiAnswer } = require("../services/companyWikiService");

test("legacy reads A:H only; V40 reads both blocks once, keeping the schemas separate", async () => {
  const legacy = await getAllCompanyWikiItems();
  const snapshot = await readV40WikiItems();
  assert.deepEqual(snapshot.companyItems, legacy);
  assert.deepEqual(snapshot.commonItems.map(({ company_id, status }) => [company_id, status]), [["common", "draft"], ["common", "active"]]);
  const reply = await findCompanyWikiAnswer({ companyId: "kanai_suit", faqKey: "parking", wikiItems: snapshot.companyItems });
  assert.equal(reply.item.answer_text, "専用駐車場はありません。");
  assert.deepEqual(ranges, ["company_wiki!A:H", "company_wiki!A:O"]);
});
