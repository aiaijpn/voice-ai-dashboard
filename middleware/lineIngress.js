"use strict";

const { createWindowBudget } = require("../utils/windowBudget");

function createLineIngress({ concurrency = 8, now = Date.now, perUser = 10, total = 60 } = {}) {
  const budget = createWindowBudget({ windowMs: 60_000, perKey: perUser, total, now });
  const seen = new Map();
  let inFlight = 0;

  function admit(event) {
    if (!event || event.mode === "standby" ||
        !(event.type === "postback" || (event.type === "message" && event.message?.type === "text")) ||
        !event.source || typeof event.source !== "object") return false;
    const user = event.source.userId || event.source.groupId || event.source.roomId || "";
    const id = event.webhookEventId || event.message?.id;
    const time = now();
    for (const [key, expires] of seen) {
      if (expires > time) break;
      seen.delete(key);
    }
    if ((id && seen.has(id)) || inFlight >= concurrency || !budget.take([user])) return false;
    if (id) seen.set(id, time + 600_000);
    inFlight++;
    return true;
  }

  return { admit, finish() { inFlight--; } };
}

module.exports = { createLineIngress };
