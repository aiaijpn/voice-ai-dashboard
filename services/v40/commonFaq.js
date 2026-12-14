"use strict";

function normalizeCommonQuestion(value) {
  return String(value ?? "").normalize("NFKC").toLowerCase().replace(/[\s\p{P}]+/gu, "");
}

function matchCommonQuestion(question, items = []) {
  const key = normalizeCommonQuestion(question);
  if (!key) return { matched: false, answer: "" };
  let answer = "";
  for (const item of items) {
    if (item?.company_id !== "common" || item.status !== "active") continue;
    const answerText = String(item.answer_text ?? "").trim();
    if (!answerText) continue;
    const variants = String(item.question_pattern ?? "").split(/[|｜]/u);
    variants.push(item.normalized_question);
    if (!variants.some((variant) => normalizeCommonQuestion(variant) === key)) continue;
    if (answer && answer !== answerText) return { matched: true, answer: "" };
    answer = answerText;
  }
  return { matched: Boolean(answer), answer };
}

function findCommonReply(question, items) {
  return matchCommonQuestion(question, items).answer;
}

module.exports = { normalizeCommonQuestion, matchCommonQuestion, findCommonReply };
