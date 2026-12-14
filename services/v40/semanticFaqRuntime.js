"use strict";

const { OpenAI } = require("openai");
const { readV40WikiItems } = require("../companyWikiService");
const { createSemanticFaq } = require("./semanticFaq");

const MODEL = "text-embedding-3-small";
let client;

function enabled() {
  return Boolean(process.env.OPENAI_API_KEY?.trim()) && process.env.V40_COMMON_SEMANTIC !== "false";
}

async function embed(input) {
  client ||= new OpenAI({ apiKey: process.env.OPENAI_API_KEY, timeout: 6000, maxRetries: 0 });
  const response = await client.embeddings.create({ model: MODEL, input, dimensions: 512, encoding_format: "float" });
  const data = response.data.slice().sort((a, b) => a.index - b.index);
  if (data.length !== input.length || data.some((entry, index) => entry.index !== index)) throw new Error("Incomplete embedding batch");
  return data.map((entry) => entry.embedding);
}

const service = createSemanticFaq({ embed });

async function warmCommonSemantic() {
  if (!enabled()) return;
  try {
    const { commonItems } = await readV40WikiItems();
    await service.warm(commonItems);
  } catch {
    // Missing Sheets access must not affect startup or legacy paths.
  }
}

function findCommonSemantic(question, items) {
  return enabled() ? service.find(question, items) : Promise.resolve("");
}

function commonSemanticStatus() {
  return enabled() ? service.status() : { state: "disabled" };
}

module.exports = { warmCommonSemantic, findCommonSemantic, commonSemanticStatus };
