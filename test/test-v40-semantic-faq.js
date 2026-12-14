"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createSemanticFaq, packItems } = require("../services/v40/semanticFaq");

function row(q, alias, answer, status = "active") {
  return { company_id: "common", status, normalized_question: q, question_pattern: q + "｜" + alias, answer_text: answer };
}
const known = "このLINEで何が聞ける？";
const question = "LINEでなにが出来る？";
const answer = "ご質問や相談の入口です。";
const entries = [
  row(known, "どんなことを聞けますか？", answer),
  row("通知を止めたい", "配信通知の設定", "通知をオフにできます。"),
  row("下書き", "秘密の文言", "非公開", "draft"),
];
const canaries = [{ query: question, expected: known }, { query: "東京の天気は？" }];
const vectors = new Map([
  [known.normalize("NFKC"), [1, 0, 0]],
  ["どんなことを聞けますか?", [1, 0, 0]],
  ["LINEでなにが出来る?", [0.92, 0.08, 0]],
  [question, [0.92, 0.08, 0]],
  ["通知を止めたい", [0, 1, 0]],
  ["配信通知の設定", [0, 1, 0]],
  ["東京の天気は？", [0, 0, 1]],
  ["東京の天気は?", [0, 0, 1]],
  ["何の通知ですか?", [1, 1, 0]],
]);

test("deduplicates each FAQ's variants and excludes draft rows before embedding", () => {
  const p = packItems(entries);
  assert.equal(p.answers.size, 2);
  assert.equal(p.entries.length, 4);
  assert.equal(p.entries.some(({text}) => /秘密|下書き/.test(text)), false);
});

test("retrieves a registered answer for a new phrase; rejects an unrelated question and a tie", async () => {
  const queries = [];
  const s = createSemanticFaq({ canaries, embed: async texts => {
    queries.push(texts);
    return texts.map(text => vectors.get(text));
  } });
  await s.warm(entries);
  assert.equal(s.status().state, "ready");
  assert.equal(await s.find(question, entries), answer);
  assert.equal(await s.find("東京の天気は？", entries), "");
  assert.equal(await s.find("何の通知ですか？", entries), "");
  assert.equal(await s.find(question, [{ ...entries[0], answer_text: "改訂後の回答。" }, ...entries.slice(1)]), "改訂後の回答。");
  assert.deepEqual(queries.slice(2).map(batch => batch.length), [1, 1, 1, 1]);
  const changed = [{ ...entries[0], status: "draft" }, ...entries.slice(1)];
  assert.equal(await s.find(question, changed), "");
  await s.warm(changed);
  assert.equal(await s.find(question, changed), "");
});

test("a failed live probe keeps semantic answers off, including after startup", async () => {
  const s = createSemanticFaq({ canaries, embed: async texts => texts.map(text => /天気/.test(text) ? [1, 0, 0] : vectors.get(text)) });
  await s.warm(entries);
  assert.equal(s.status().state, "probe-rejected");
  assert.equal(await s.find(question, entries), "");
});

test("embedding outage is nonblocking and shares concurrent initialization", async () => {
  let count = 0;
  const s = createSemanticFaq({ canaries, embed: async () => {
    count++;
    await new Promise(resolve => setImmediate(resolve));
    throw Object.assign(new Error("network"), { status: 503 });
  } });
  const a = s.warm(entries);
  const b = s.warm(entries);
  await Promise.all([a,b]);
  assert.equal(count, 1);
  assert.equal(s.status().state, "unavailable");
  assert.equal(await s.find(question, entries), "");
});

test("allows a strong close match like the live probe but still rejects a true near tie", async () => {
  const vec = n => [n, Math.sqrt(1 - n * n)];
  const probe = new Map([[known.normalize("NFKC"), vec(.648)], ["どんなことを聞けますか?", vec(.648)],
    ["通知を止めたい", vec(.636)], ["配信通知の設定", vec(.636)], [question, [1, 0]], ["LINEでなにが出来る?", [1, 0]],
    ["同じくらい?", [Math.cos(.008), -Math.sin(.008)]]]);
  const s = createSemanticFaq({ canaries: [], embed: async texts => texts.map(text => probe.get(text)) });
  await s.warm(entries);
  assert.equal(await s.find(question, entries), answer);
  const trulyTied = new Map(probe);
  trulyTied.set("通知を止めたい", vec(.644));
  trulyTied.set("配信通知の設定", vec(.644));
  const t = createSemanticFaq({ canaries: [], embed: async texts => texts.map(text => trulyTied.get(text)) });
  await t.warm(entries);
  assert.equal(await t.find(question, entries), "");
});
