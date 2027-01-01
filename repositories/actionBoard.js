"use strict";

const { createSheetsClient } = require("./conversationRepository");

const { dueDates } = require("../services/actionBoard");

const tab = "operator_action_board";
const range = tab + "!A1:A25";

function createActionBoard({ getClient = createSheetsClient, spreadsheetId } = {}) {
  let client;
  let tail = Promise.resolve();
  const serial = (work) => {
    const pending = tail.then(work);
    tail = pending.catch(() => {});
    return pending;
  };

  async function read() {
    if (!spreadsheetId) throw new Error("Action board spreadsheet is not configured");
    const { spreadsheets } = client ||= getClient();
    const meta = await spreadsheets.get({ spreadsheetId, fields: "sheets(properties(title))" });
    const exists = meta.data.sheets?.some((sheet) => sheet.properties?.title === tab);
    if (!exists) return { exists, board: null };
    const { data } = await spreadsheets.values.get({ spreadsheetId, range });
    const [format, ...chunks] = (data.values || []).map(([value]) => value || "");
    if (!format) return { exists, board: null };
    if (format !== "eiichi-action-v1") throw new Error("Unknown action board format");
    return { exists, board: JSON.parse(chunks.join("")) };
  }

  return {
    get: () => serial(async () => (await read()).board),
    save: (revision, content) => serial(async () => {
      const { exists, board } = await read();
      if ((board?.revision ?? 0) !== revision) return null;
      const { spreadsheets } = client;
      if (!exists) {
        await spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests: [
          { addSheet: { properties: { title: tab } } },
        ] } });
      }
      const updated = { ...content, revision: revision + 1 };
      const encoded = JSON.stringify(updated);
      const chunks = encoded.match(/[\s\S]{1,16000}/gu) || [];
      const values = Array.from({ length: 25 }, (_, index) => [
        index === 0 ? "eiichi-action-v1" : (chunks[index - 1] || ""),
      ]);
      const dates = dueDates(updated);
      const projection = [["eiichi-action-due-v1"], ...Array.from({ length: 40 }, (_, index) => [dates[index] ?? ""])];
      await spreadsheets.values.batchUpdate({
        spreadsheetId,
        requestBody: {
          valueInputOption: "RAW",
          data: [
            { range, values },
            { range: tab + "!C1:C41", values: projection },
          ],
        },
      });
      return updated;
    }),
  };
}

module.exports = { createActionBoard };
