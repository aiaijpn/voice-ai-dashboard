"use strict";

function isLineOperator(event, verified) {
  const id = (process.env.HANDOFF_OPERATOR_LINE_ID || process.env.NOTIFICATION_OPERATOR_LINE_ID || "").trim();
  return verified === true && /^U[a-f0-9]{32}$/i.test(id) &&
    event.source?.type === "user" && event.source.userId === id;
}

module.exports = { isLineOperator };
