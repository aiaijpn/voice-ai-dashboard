"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const express = require("express");
const basicAuth = require("../middleware/basicAuth");
const { createActionRouter } = require("../routes/actionBoard");
const { createActionBoard } = require("../repositories/actionBoard");
const { createOperatorRouter } = require("../routes/operatorPanel");

test("起動トップの選択、認証、共有台帳の保存と競合", async () => {
  let exists = false;
  let values = [];
  const options = {
    spreadsheetId: "fixture",
    getClient: () => ({
      spreadsheets: {
        get: async () => ({ data: { sheets: exists ? [{ properties: { title: "operator_action_board" } }] : [] } }),
        batchUpdate: async () => { exists = true; },
        values: {
          get: async () => ({ data: { values } }),
          update: async (request) => {
            assert.equal(request.valueInputOption, "RAW");
            values = request.requestBody.values;
          },
        },
      },
    }),
  };
  process.env.BASIC_USER = "fixture";
  process.env.BASIC_PASS = "fixture";
  const app = express();
  app.use(express.json(), express.urlencoded({ extended: false }));
  app.use("/operator/action", basicAuth, createActionRouter(createActionBoard(options)));
  app.use("/operator", basicAuth, createOperatorRouter());
  const server = app.listen(0);
  const root = "http://127.0.0.1:" + server.address().port;
  const request = (path, opts = {}) => fetch(root + path, {
    ...opts, redirect: "manual", headers: {
      Authorization: "Basic " + Buffer.from("fixture:fixture").toString("base64"),
      Origin: root, ...opts.headers,
    },
  });
  const send = (body) => request("/operator/action/state", {
    method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" },
  });
  try {
    assert.equal((await fetch(root + "/operator/action/state")).status, 401);
    assert.equal((await request("/operator/action/")).status, 200);
    assert.match(await (await request("/operator")).text(), /LINE管理/);
    const start = await request("/operator/start-page", {
      method: "POST", body: new URLSearchParams({ page: "action" }),
    });
    assert.equal(start.status, 303);
    const headers = { Cookie: start.headers.get("set-cookie").split(";")[0] };
    assert.equal((await request("/operator", { headers })).headers.get("location"), "/operator/action/");
    assert.match(await (await request("/operator?view=line", { headers })).text(), /相談対応/);
    const state = await (await request("/operator/action/state")).json();
    assert.equal(exists, false);
    const task = {
      id: "t", title: "提案", steps: ["準備", "提案"], stage: 0, next: "資料を作成する",
      date: "2027-01-08", wait: "", history: [],
    };
    state.projects.push({ id: "p", name: "案件", featured: "t", tasks: [task], records: [] });
    assert.equal((await send(state)).status, 200);
    assert.equal((await send(state)).status, 409);
    assert.equal((await createActionBoard(options).get()).projects[0].tasks[0].next, task.next);
    state.revision = 1;
    state.projects[0].records.push({ date: "2027-01-08", title: "記録", url: "javascript:alert(1)", summary: "" });
    assert.equal((await send(state)).status, 400);
    state.projects[0].records[0].url = "https://example.com/";
    assert.equal((await send(state)).status, 200);
  } finally { await new Promise((resolve) => server.close(resolve)); }
});
