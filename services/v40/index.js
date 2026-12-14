"use strict";

const { runV37 } = require("../v37");
const { readV40WikiItems } = require("../companyWikiService");
const { error: logError } = require("../../utils/logger");
const { matchCommonQuestion } = require("./commonFaq");
const { findCommonSemantic } = require("./semanticFaqRuntime");
const { resolveV40Company } = require("./resolveCompany");
const { resolveRichMenu } = require("./richMenu");

// Share V37's Wiki/stock reply path, but never forward its optional fixed theme.
async function runV40({ rid, bot_id, userId, userMessage, conversationHistory, v40StartedAt } = {}) {
  let snapshot;
  try {
    snapshot = await readV40WikiItems();
  } catch (error) {
    logError(`[${rid || "v40"}] Common FAQ lookup unavailable`, error?.message || error);
  }

  const exact = matchCommonQuestion(userMessage, snapshot?.commonItems);

  return runV37(
    { rid, bot_id, userId, userMessage, conversationHistory },
    {
      resolve: (input) => resolveV40Company({ ...input, v40StartedAt }),
      wikiItems: snapshot?.companyItems,
      menuReply: resolveRichMenu({ userMessage, conversationHistory }),
      commonReply: exact.answer,
      semanticReply: exact.matched || !snapshot ? null : () => findCommonSemantic(userMessage, snapshot.commonItems),
    }
  );
}

module.exports = { runV40 };
