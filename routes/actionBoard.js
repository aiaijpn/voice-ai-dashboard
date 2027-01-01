"use strict";

const express = require("express");
const path = require("node:path");
const origin = require("../middleware/operatorOrigin");
const { blankBoard, validBoard, dueCount } = require("../services/actionBoard");
const { error: logError } = require("../utils/logger");

function createActionRouter(board) {
  const router = express.Router();
  router.use(origin);
  const respond = (handler) => async (req, res) => {
    try { await handler(req, res); }
    catch (error) {
      logError("Action board storage error", error?.code || error?.name);
      res.status(503).json({ error: "台帳に接続できませんでした。" });
    }
  };
  const withCount = (state) => ({ ...state, dueCount: dueCount(state) });
  router.get("/state", respond(async (_req, res) => {
    res.set("Cache-Control", "no-store").json(withCount((await board.get()) || blankBoard()));
  }));
  router.post("/state", respond(async (req, res) => {
    if (!validBoard(req.body)) return res.status(400).json({ error: "入力形式または保存容量を確認してください。" });
    const { revision, projects, today, focus } = req.body;
    const updated = await board.save(revision, { projects, today, focus });
    if (!updated) return res.status(409).json({ error: "別の画面で更新されました。画面を開き直してから再入力してください。" });
    return res.json(withCount(updated));
  }));
  router.use(express.static(path.join(__dirname, "../views/action")));
  return router;
}

module.exports = { createActionRouter };
