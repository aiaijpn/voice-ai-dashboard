"use strict";

const { runV37 } = require("../v37");
const { resolveV40Company } = require("./resolveCompany");

// Share V37's Wiki/stock reply path, but never forward its optional fixed theme.
async function runV40({ rid, bot_id, userId, userMessage, conversationHistory, v40StartedAt } = {}) {
  return runV37(
    { rid, bot_id, userId, userMessage, conversationHistory },
    { resolve: (input) => resolveV40Company({ ...input, v40StartedAt }) }
  );
}

module.exports = { runV40 };
