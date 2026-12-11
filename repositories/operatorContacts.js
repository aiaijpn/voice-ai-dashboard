"use strict";

const { createSheetsClient } = require("./conversationRepository");
const tab = "operator_contacts";
const fields = ["botId", "userId", "alias"];
const validContact = (r) => typeof r.botId === "string" && /^[\w.-]{1,100}$/.test(r.botId) &&
  typeof r.userId === "string" && /^U[0-9a-fA-F]{32}$/.test(r.userId);
const keyOf = (r) => JSON.stringify([r.botId, r.userId]);

function createContacts({ getClient = createSheetsClient, getSpreadsheet = () => process.env.SPREADSHEET_ID } = {}) {
  let client;
  let tail = Promise.resolve();
  const serial = (fn) => {
    const job = tail.then(fn);
    tail = job.catch(() => {});
    return job;
  };
  function connection() {
    const spreadsheetId = getSpreadsheet()?.trim();
    if (!spreadsheetId) throw new Error("Missing contacts spreadsheet");
    return { spreadsheetId, sheets: (client ||= getClient()).spreadsheets };
  }
  async function read({ spreadsheetId, sheets }) {
    const { data } = await sheets.get({ spreadsheetId, fields: "sheets(properties(title))" });
    if (!data.sheets?.some((s) => s.properties?.title === tab)) return null;
    const result = await sheets.values.get({ spreadsheetId, range: tab + "!A1:C" });
    const [header = [], ...values] = result.data.values || [];
    if (header.length && fields.some((name, i) => header[i] !== name)) throw new Error("Invalid contacts header");
    const rows = values.map(([botId, userId, alias], i) => ({ botId, userId, alias, row: i + 2 }))
      .filter((r) => validContact(r) && typeof r.alias === "string" && r.alias);
    return { header, rows };
  }
  return {
    list: () => serial(async () => (await read(connection()))?.rows || []),
    save: (record) => serial(async () => {
      if (!validContact(record) || typeof record.alias !== "string" || !record.alias.trim() ||
          record.alias.trim().length > 80) throw new Error("Invalid contact");
      const { spreadsheetId, sheets } = connection();
      let current = await read({ spreadsheetId, sheets });
      if (!current) {
        await sheets.batchUpdate({ spreadsheetId, requestBody: { requests: [{ addSheet: { properties: { title: tab } } }] } });
        current = { header: [], rows: [] };
      }
      if (!current.header.length) await sheets.values.update({
        spreadsheetId, range: tab + "!A1:C1", valueInputOption: "RAW", requestBody: { values: [fields] },
      });
      const existing = current.rows.find((r) => keyOf(r) === keyOf(record));
      const requestBody = { values: [[record.botId, record.userId, record.alias.trim()]] };
      if (existing) await sheets.values.update({
        spreadsheetId, range: tab + "!A" + existing.row + ":C" + existing.row, valueInputOption: "RAW", requestBody,
      });
      else await sheets.values.append({
        spreadsheetId, range: tab + "!A:C", valueInputOption: "RAW", insertDataOption: "INSERT_ROWS", requestBody,
      });
    }),
  };
}

module.exports = { createContacts, contacts: createContacts(), validContact, keyOf };
