"use strict";

function normalizeCommonQuestion(value) {
  return String(value ?? "").normalize("NFKC").toLowerCase().replace(/[\s\p{P}]+/gu, "");
}

function findCommonReply(question, items = []) {
  const key = normalizeCommonQuestion(question);
  if (!key) return "";
  let answer = "";
  for (const item of items) {
    if (item?.company_id !== "common" || item.status !== "active") continue;
    const answerText = String(item.answer_text ?? "").trim();
    if (!answerText) continue;
    const variants = String(item.question_pattern ?? "").split(/[|｜]/u);
    variants.push(item.normalized_question);
    if (!variants.some((variant) => normalizeCommonQuestion(variant) === key)) continue;
    if (answer && answer !== answerText) return "";
    answer = answerText;
  }
  return answer;
}

module.exports = { findCommonReply };
