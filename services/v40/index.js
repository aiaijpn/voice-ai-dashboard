"use strict";

const { runV37 } = require("../v37");
const { readV40WikiItems } = require("../companyWikiService");
const { error: logError } = require("../../utils/logger");
const { findCommonReply } = require("./commonFaq");
const { resolveV40Company } = require("./resolveCompany");

// Share V37's Wiki/stock reply path, but never forward its optional fixed theme.
async function runV40({ rid, bot_id, userId, userMessage, conversationHistory, v40StartedAt } = {}) {
  let snapshot;
  try {
    snapshot = await readV40WikiItems();
  } catch (error) {
    logError(`[${rid || "v40"}] Common FAQ lookup unavailable`, error?.message || error);
  }

  return runV37(
    { rid, bot_id, userId, userMessage, conversationHistory },
    {
      resolve: (input) => resolveV40Company({ ...input, v40StartedAt }),
      wikiItems: snapshot?.companyItems,
      commonReply: findCommonReply(userMessage, snapshot?.commonItems),
    }
  );
}

module.exports = { runV40 };
