"use strict";

const { createSheetsClient } = require("./conversationRepository");

const tab = "human_handoffs";
const fields = [
  "id", "botId", "userId", "state", "openedAt", "updatedAt",
  "eventId", "notification", "replyKey", "replyDraft", "history", "summary", "targetId",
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
  const { data } = await client.spreadsheets.values.get({ spreadsheetId, range: `${tab}!A1:M1` });
  const header = data.values?.[0];
  if (!header?.length) {
    await client.spreadsheets.values.update({
      spreadsheetId, range: `${tab}!A1:M1`, valueInputOption: "RAW", requestBody: { values: [fields] },
    });
  } else {
    const old = fields.slice(0, 11);
    const extension = fields.slice(11);
    if (old.some((key, i) => header[i] !== key) ||
        extension.some((key, i) => header[11 + i] && header[11 + i] !== key)) {
      throw new Error("Unexpected human_handoffs header");
    }
    if (extension.some((key, i) => header[11 + i] !== key)) {
      await client.spreadsheets.values.update({
        spreadsheetId, range: `${tab}!L1:M1`, valueInputOption: "RAW", requestBody: { values: [extension] },
      });
    }
  }
}

async function ready() {
  if (!setup) setup = ensureTab().catch((err) => { setup = undefined; throw err; });
  await setup;
  return dependencies();
}

async function readRows({ client, spreadsheetId }) {
  const { data } = await client.spreadsheets.values.get({ spreadsheetId, range: `${tab}!A2:M` });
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
  return (await readRows(deps)).filter(isTicket);
}

async function add(record) {
  const { client, spreadsheetId } = await ready();
  const { data } = await client.spreadsheets.values.append({
    spreadsheetId, range: `${tab}!A:M`, valueInputOption: "RAW", insertDataOption: "INSERT_ROWS",
    requestBody: { values: [fields.map((k) => record[k] ?? "")] },
  });
  const row = Number(data.updates?.updatedRange?.match(/!A(\d+):[A-Z]+\d+$/)?.[1]);
  if (!row) throw new Error("Cannot identify row for new handoff");
  return { ...record, row };
}

async function update(record) {
  if (!Number.isInteger(record.row) || record.row < 2) throw new Error("Invalid handoff row");
  const { client, spreadsheetId } = await ready();
  await client.spreadsheets.values.update({
    spreadsheetId, range: `${tab}!A${record.row}:M${record.row}`, valueInputOption: "RAW",
    requestBody: { values: [fields.map((k) => record[k] ?? "")] },
  });
  return record;
}

const isTicket = (row) => ["pending", "human", "replied", "closed"].includes(row.state);

async function updateMany(records) {
  const { client, spreadsheetId } = await ready();
  const data = records.map(record => {
    if (!Number.isInteger(record.row) || record.row < 2) throw new Error("Invalid handoff row");
    return { range: `${tab}!A${record.row}:M${record.row}`, values: [fields.map(key => record[key] ?? "")] };
  });
  await client.spreadsheets.values.batchUpdate({
    spreadsheetId, requestBody: { valueInputOption: "RAW", data },
  });
}

module.exports = { list, peek, add, update, updateMany, isTicket };
