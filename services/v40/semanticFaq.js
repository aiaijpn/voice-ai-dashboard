"use strict";

const { createHash } = require("node:crypto");
const { normalizeCommonQuestion } = require("./commonFaq");

const MIN_SCORE = 0.55;
const MIN_MARGIN = 0.04;
const STRONG_SCORE = 0.60;
const STRONG_MIN_MARGIN = 0.01;
const CANARIES = [
  { query: "LINEでなにが出来る？", expected: "このLINEで何が聞ける？" },
  { query: "ここで何を聞ける？", expected: "このLINEで何が聞ける？" },
  { query: "通知が多いのでオフにしたい", expected: "通知を止めたい" },
  { query: "明日の東京の天気は？" },
  { query: "三番目の素数はいくつ？" },
  { query: "日本の首都はどこですか？" },
  { query: "今月の円相場を予想して" },
  { query: "通知を切るにはどうすればいい？", expected: "通知を止めたい" },
  { query: "LINEの株価はいくらですか？" },
  { query: "東京から大阪までの新幹線の速さを教えて" },
];

function packItems(items) {
  const groups = new Map();
  for (const item of items || []) {
    if (item?.company_id !== "common" || item.status !== "active") continue;
    const answer = String(item.answer_text ?? "").trim();
    const canonical = normalizeCommonQuestion(item.normalized_question);
    if (!canonical || !answer) continue;
    if (!groups.has(canonical)) groups.set(canonical, { answer, ambiguous: false, variants: new Map() });
    const group = groups.get(canonical);
    if (group.answer !== answer) group.ambiguous = true;
    for (const value of [...String(item.question_pattern || "").split(/[|｜]/u), item.normalized_question]) {
      const key = normalizeCommonQuestion(value);
      if (key && !group.variants.has(key)) group.variants.set(key, String(value).normalize("NFKC").trim());
    }
  }
  const answers = new Map();
  const entries = [];
  for (const [id, group] of groups) {
    if (group.ambiguous) continue;
    answers.set(id, group.answer);
    for (const text of group.variants.values()) entries.push({ id, text });
  }
  entries.sort((a, b) => a.id.localeCompare(b.id) || a.text.localeCompare(b.text));
  return { answers, entries, key: createHash("sha256").update(JSON.stringify(entries)).digest("hex") };
}

function unit(values) {
  if (!Array.isArray(values) || !values.length || !values.every(Number.isFinite)) throw new Error("Invalid vector");
  const norm = Math.sqrt(values.reduce((sum, n) => sum + n * n, 0));
  if (!Number.isFinite(norm) || norm === 0) throw new Error("Invalid vector norm");
  return Float32Array.from(values, (n) => n / norm);
}

function rank(query, entries, vectors) {
  const topByFaq = new Map();
  const q = unit(query);
  for (let i = 0; i < entries.length; i++) {
    if (q.length !== vectors[i].length) throw new Error("Vector dimension mismatch");
    let score = 0;
    for (let j = 0; j < q.length; j++) score += q[j] * vectors[i][j];
    const id = entries[i].id;
    if (score > (topByFaq.get(id) ?? -Infinity)) topByFaq.set(id, score);
  }
  const [first, second] = [...topByFaq.entries()].sort((a, b) => b[1] - a[1]);
  if (!first) return { id: "", score: 0, margin: 0 };
  return { id: first[0], score: first[1], margin: first[1] - (second?.[1] ?? -1) };
}

function accepts(result) {
  return (result.score >= MIN_SCORE && result.margin >= MIN_MARGIN) ||
    (result.score >= STRONG_SCORE && result.margin >= STRONG_MIN_MARGIN);
}

function createSemanticFaq({ embed, canaries = CANARIES, cooldownMs = 60000 }) {
  let cache = null;
  let inflight = null;
  let retryAt = 0;
  let status = { state: "idle" };
  const size = 120;

  function prepare(source) {
    if (!source.entries.length) {
      status = { state: "empty" };
      return Promise.resolve(null);
    }
    if (cache?.key === source.key) return Promise.resolve(cache);
    if (inflight) return inflight;
    if (Date.now() < retryAt) return Promise.resolve(null);

    status = { state: "building", faqs: source.answers.size, variants: source.entries.length };
    inflight = (async () => {
      try {
        const batches = [];
        for (let i = 0; i < source.entries.length; i += size) {
          batches.push(source.entries.slice(i, i + size).map((item) => item.text));
        }
        const all = (await Promise.all(batches.map(embed))).flat();
        if (all.length !== source.entries.length) throw new Error("Embedding count mismatch");
        const vectors = all.map(unit);
        const canaryVectors = canaries.length ? await embed(canaries.map((item) => item.query)) : [];
        if (canaryVectors.length !== canaries.length) throw new Error("Probe count mismatch");
        const checks = canaries.map((item, index) => {
          const result = rank(canaryVectors[index], source.entries, vectors);
          const accepted = accepts(result);
          const correct = item.expected ? result.id === normalizeCommonQuestion(item.expected) : !accepted;
          return { pass: item.expected ? correct && accepted : correct,
            positive: Boolean(item.expected), accepted, correct,
            score: +result.score.toFixed(3), margin: +result.margin.toFixed(3) };
        });
        // Require the reported miss to work, no wrong answer in the probes, and no false positives.
        const safe = (!checks.length || checks[0].pass) &&
          checks.every((check) => check.pass || (check.positive && !check.accepted));
        status = { state: safe ? "ready" : "probe-rejected", faqs: source.answers.size,
          variants: source.entries.length, checks };
        cache = { key: source.key, vectors, safe };
        return cache;
      } catch (error) {
        retryAt = Date.now() + cooldownMs;
        status = { state: "unavailable", code: Number(error?.status) || undefined };
        return null;
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  }

  async function find(question, items) {
    const text = String(question ?? "").normalize("NFKC").trim();
    if (text.length < 4 || text.length > 300 || !normalizeCommonQuestion(text)) return "";
    const source = packItems(items);
    if (cache?.key !== source.key) {
      // A cold or changed index builds in the background. Existing replies stay available.
      void prepare(source);
      return "";
    }
    if (!cache.safe) return "";
    const current = cache;
    try {
      const [query] = await embed([text]);
      const result = rank(query, source.entries, current.vectors);
      return accepts(result) ? (source.answers.get(result.id) || "") : "";
    } catch {
      return "";
    }
  }

  return { warm: (items) => prepare(packItems(items)), find, status: () => status };
}

module.exports = { createSemanticFaq, packItems };
