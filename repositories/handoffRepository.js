"use strict";

const { createSheetsClient } = require("./conversationRepository");

const tab = "human_handoffs";
const fields = [
  "id", "botId", "userId", "state", "openedAt", "updatedAt",
  "eventId", "notification", "replyKey", "replyDraft", "history",
];
let client, setup;

function dependencies() {
  if (!client) client = createSheetsClient();
  const spreadsheetId = process.env.SPREADSHEET_ID?.trim();
  if (!spreadsheetId) throw new Error("Missing SPREADSHEET_ID");
  return { client, spreadsheetId };
}

async function ensureTab() {
  const { client, spreadsheetId } = dependencies();
  const file = await client.spreadsheets.get({
    spreadsheetId, fields: "sheets(properties(title))",
  });
  if (!file.data.sheets?.some((s) => s.properties?.title === tab)) {
    await client.spreadsheets.batchUpdate({
      spreadsheetId, requestBody: { requests: [{ addSheet: { properties: { title: tab } } }] },
    });
  }
  const { data } = await client.spreadsheets.values.get({ spreadsheetId, range: `${tab}!A1:K1` });
  const header = data.values?.[0];
  if (!header?.length) {
    await client.spreadsheets.values.update({
      spreadsheetId, range: `${tab}!A1:K1`, valueInputOption: "RAW", requestBody: { values: [fields] },
    });
  } else if (fields.some((k, i) => header[i] !== k)) {
    throw new Error("Unexpected human_handoffs header");
  }
}

async function ready() {
  if (!setup) setup = ensureTab().catch((err) => { setup = undefined; throw err; });
  await setup;
  return dependencies();
}

async function readRows({ client, spreadsheetId }) {
  const { data } = await client.spreadsheets.values.get({ spreadsheetId, range: `${tab}!A2:K` });
  return (data.values || []).flatMap((cells, i) => cells[0] ? [{
    row: i + 2,
    ...Object.fromEntries(fields.map((key, n) => [key, String(cells[n] ?? "")])),
  }] : []);
}

async function list() {
  return readRows(await ready());
}

async function peek() {
  const deps = dependencies();
  const { data } = await deps.client.spreadsheets.get({
    spreadsheetId: deps.spreadsheetId, fields: "sheets(properties(title))",
  });
  if (!data.sheets?.some((s) => s.properties?.title === tab)) return [];
  return readRows(deps);
}

async function add(record) {
  const { client, spreadsheetId } = await ready();
  const { data } = await client.spreadsheets.values.append({
    spreadsheetId, range: `${tab}!A:K`, valueInputOption: "RAW", insertDataOption: "INSERT_ROWS",
    requestBody: { values: [fields.map((k) => record[k] ?? "")] },
  });
  const row = Number(data.updates?.updatedRange?.match(/!A(\d+):K\d+$/)?.[1]);
  if (!row) throw new Error("Cannot identify row for new handoff");
  return { ...record, row };
}

async function update(record) {
  if (!Number.isInteger(record.row) || record.row < 2) throw new Error("Invalid handoff row");
  const { client, spreadsheetId } = await ready();
  await client.spreadsheets.values.update({
    spreadsheetId, range: `${tab}!A${record.row}:K${record.row}`, valueInputOption: "RAW",
    requestBody: { values: [fields.map((k) => record[k] ?? "")] },
  });
  return record;
}

module.exports = { list, peek, add, update };
