"use strict";

const { createHash } = require("node:crypto");
const { CONVERSATION_SHEET_NAME, createSheetsClient, mapRowToConversation } = require("../repositories/conversationRepository");
const { validContact } = require("../repositories/operatorContacts");

const sourceTypes = new Set(["user_message", "ai_reply", "admin_message"]);
const keyFor = (r) => createHash("sha256").update(JSON.stringify([r.botId, r.userId])).digest("hex");
const toTime = (value) => {
  const number = Number(value);
  const time = Number.isFinite(number) ? number : Date.parse(value);
  return Number.isFinite(time) && time > 0 && time <= 8.64e15 ? time : 0;
};
const searchable = (value) => String(value ?? "").normalize("NFKC").toLocaleLowerCase("ja");
const matches = (thread, alias, query) => {
  const term = searchable(query);
  return !term || searchable(alias).includes(term) ||
    searchable(thread.userId).includes(term) || thread.items.some((m) => searchable(m.text).includes(term));
};

function groupRows(rows, botId) {
  const indexed = new Map();
  for (const value of rows) {
    const row = mapRowToConversation(value);
    if (row.botId !== botId || !validContact(row) || !sourceTypes.has(row.sourceType)) continue;
    // 管理画面からの個別送信はAI参照用に複製される。会話表示は実送信の行を使う。
    if (row.sourceType === "ai_reply" && row.operatorMemo === "operator panel send (assistant mirror)") continue;
    const text = String(row.userMessage || row.aiReply || "");
    if (!text.trim()) continue;
    const id = keyFor(row);
    if (!indexed.has(id)) indexed.set(id, { id, botId: row.botId, userId: row.userId, items: [] });
    indexed.get(id).items.push({ sourceType: row.sourceType, timestamp: toTime(row.timestamp), text });
  }
  const threads = [...indexed.values()];
  for (const thread of threads) {
    thread.items.sort((a, b) => a.timestamp - b.timestamp);
    thread.latest = thread.items.at(-1);
  }
  return threads.sort((a, b) => b.latest.timestamp - a.latest.timestamp || a.id.localeCompare(b.id));
}

function createHistoryService({
  getClient = createSheetsClient, getSpreadsheet = () => process.env.SPREADSHEET_ID,
  getBotId = () => process.env.BOT_ID || "voice-ai-dashboard", now = Date.now,
} = {}) {
  let inFlight;
  let cached;
  let client;
  async function snapshot() {
    const spreadsheetId = getSpreadsheet()?.trim();
    if (!spreadsheetId) throw Error("Missing conversation spreadsheet");
    const botId = getBotId();
    const scope = JSON.stringify([spreadsheetId, botId]);
    const target = { scope, read: async () => {
      const { data } = await (client ||= getClient()).spreadsheets.values.get({
        spreadsheetId, range: CONVERSATION_SHEET_NAME + "!A2:H",
      });
      const rows = Array.isArray(data.values) ? data.values : [];
      return groupRows(rows, botId);
    } };
    if (cached?.scope === scope && cached.until > now()) return cached.threads;
    if (inFlight?.scope === scope) return inFlight.promise;
    const promise = target.read().then((threads) => {
      cached = { scope, threads, until: now() + 8000 };
      return threads;
    }).finally(() => { if (inFlight?.promise === promise) inFlight = undefined; });
    inFlight = { scope, promise };
    return promise;
  }
  return { list: snapshot, find: async (id) => (await snapshot()).find((thread) => thread.id === id) };
}

module.exports = { createHistoryService, history: createHistoryService(), groupRows, keyFor, matches };
