"use strict";
const { createSheetsClient } = require("./conversationRepository");
const { emptyState, validPolicy } = require("../notifications/dailyPolicy");
const chunkSize = 12_000;
const plain = (v) => v && typeof v === "object" && !Array.isArray(v);

function createNotificationStore({
  getClient = createSheetsClient,
  getSpreadsheet = () => process.env.SPREADSHEET_ID,
  getEnv = () => process.env.APP_ENV,
  tabPrefix = "operator_notifications",
  magic = "operator-notification-v2",
  initial = emptyState,
  validate = (state) => validPolicy(state.policy) && plain(state.grants) && plain(state.attempts),
} = {}) {
  let client, cached, tail = Promise.resolve();
  const serial = (fn) => {
    const work = tail.then(fn);
    tail = work.catch(()=>{});
    return work;
  };
  function connection() {
    const spreadsheetId = getSpreadsheet()?.trim();
    if (!spreadsheetId) throw Error("Missing notification spreadsheet");
    const tab = tabPrefix + "_" + (getEnv() === "staging" ? "staging" : "production");
    return { spreadsheetId, tab, sheets:(client ||= getClient()).spreadsheets };
  }
  async function read({ spreadsheetId, tab, sheets }) {
    const file = await sheets.get({ spreadsheetId,fields:"sheets(properties(title))" });
    if (!file.data.sheets?.some((s)=>s.properties?.title===tab)) return {state:initial(),exists:false};
    const result = await sheets.values.get({ spreadsheetId,range:tab+"!1:1" });
    const [schema,count,...parts] = result.data.values?.[0] || [];
    if (schema === undefined) return {state:initial(),exists:true};
    if (schema !== magic || !(Number(count)>0) || Number(count)>parts.length) throw Error("Invalid notification state header");
    const state = JSON.parse(parts.slice(0,Number(count)).join(""));
    if (!validate(state))
      throw Error("Invalid notification state");
    return {state,exists:true};
  }
  async function write({ spreadsheetId,tab,sheets }, state, exists) {
    if (!exists) await sheets.batchUpdate({spreadsheetId,requestBody:{requests:[{addSheet:{properties:{title:tab,gridProperties:{rowCount:1,columnCount:100}}}}]}});
    const payload = JSON.stringify(state);
    const parts = [];
    for (let i=0;i<payload.length;i+=chunkSize) parts.push(payload.slice(i,i+chunkSize));
    await sheets.values.update({ spreadsheetId,range:tab+"!A1",valueInputOption:"RAW",
      requestBody:{values:[[magic,parts.length,...parts]]} });
  }
  return {
    inspect:(fn)=>serial(async()=>{
      const c=connection(), scope=c.spreadsheetId+":"+c.tab;
      if (cached?.scope === scope && cached.until > Date.now()) return fn(cached.state);
      const {state}=await read(c);
      cached={scope,state,until:Date.now()+3000};
      return fn(state);
    }),
    transact:(fn)=>serial(async()=>{
      const c=connection(), {state,exists}=await read(c);
      const result=fn(state);
      if (result.changed) {
        cached=undefined;
        await write(c,state,exists);
      }
      return result.value;
    }),
  };
}
module.exports = { createNotificationStore, store:createNotificationStore() };
