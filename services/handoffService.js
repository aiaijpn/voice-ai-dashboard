"use strict";

const { randomUUID } = require("node:crypto");
const repository = require("../repositories/handoffRepository");
const history = require("./historyService");
const { usesLineConsent } = require("./conversationEngine/defaults");
const { cleanSummary, offerMessage, TTL_MS } = require("./v51/lineOffer");
const { isHandoffConsent } = require("./v50/handoff");
const { sendOperatorMessage } = require("./operatorSendService");
const { sendPush } = require("../modules/lineSender");
const { createWindowBudget } = require("../utils/windowBudget");

const isLineId = (id) => /^U[a-f0-9]{32}$/i.test(id || "");
const active = (row) => ["pending", "human", "replied"].includes(row.state);
const held = (row) => ["human", "replied"].includes(row.state);
const notificationQueued = status => status === "queued" || status?.startsWith("batch:");

function config(env = process.env) {
  if (String(env.HANDOFF_ENABLED).toLowerCase() !== "true") return null;
  if (!env.LINE_CHANNEL_SECRET?.trim() || !env.BASIC_USER?.trim() || !env.BASIC_PASS ||
      !isLineId(env.HANDOFF_OPERATOR_LINE_ID?.trim())) return null;
  try {
    const url = new URL(env.HANDOFF_PUBLIC_URL || env.RENDER_EXTERNAL_URL || "");
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return { operator: env.HANDOFF_OPERATOR_LINE_ID.trim(), origin: url.origin };
  } catch {
    return null;
  }
}

function lineConsentEnabled(env = process.env) {
  return env.HANDOFF_V51_ENABLED?.trim().toLowerCase() !== "false" &&
    (env.APP_ENV?.trim() !== "staging" || env.LINE_PUSH_ENABLED?.trim().toLowerCase() === "true");
}

function dashboardCommand(text, source) {
  if (!/^[＊*](?:[ \t　]*ダッシュボード)?$/u.test(String(text ?? "").trim())) return null;
  const settings = config();
  if (!settings || source?.type !== "user" || source.userId !== settings.operator) {
    return { replyText: "" };
  }
  return { replyText: `栄一ツールの管理ダッシュボード\n${settings.origin}/operator\n\n「業務自動化相談の対応一覧」から引き継ぎを解除できます。` };
}

function createHandoffService({
  repo = repository, getHistory = history.getConversationHistory,
  saveHistory = history.saveConversationHistory, push = sendPush,
  reply = sendOperatorMessage, readConfig = config, consentEnabled = lineConsentEnabled, now = Date.now,
  notificationBudget = createWindowBudget({ windowMs: 600_000, perKey: 2, total: 10, now }),
} = {}) {
  // Render runs one application instance. Serialize state + sends within that instance.
  let chain = Promise.resolve();
  function serial(task) {
    const work = chain.then(task);
    chain = work.catch(() => {});
    return work;
  }
  function write(row, changes) {
    return repo.update({ ...row, ...changes, updatedAt: now() });
  }

  async function inbound(input, autoReply, { acknowledgeHeld, replyWithOffer } = {}) {
    const settings = readConfig();
    const operatorSelf = settings && input.userId === settings.operator;
    if (!settings || !isLineId(input.userId) || !input.eventId || !Number.isFinite(input.eventTime) || input.eventTime <= 0) return autoReply();

    return serial(async () => {
      let rows;
      try { rows = await repo.list(); }
      catch {
        if (operatorSelf && !isHandoffConsent(input.text)) return autoReply();
        // With no reliable state we cannot know whether a human owns the conversation.
        console.error("handoff: state unavailable; automatic reply skipped");
        return;
      }
      const related = rows.filter((row) => row.botId === input.botId && row.userId === input.userId);
      const current = related.findLast(active);
      if (related.some((row) => row.eventId === input.eventId) ||
          related.some((row) => row.state === "closed" && input.eventTime <= Number(row.updatedAt))) return;

      if (current && held(current)) {
        const saved = await saveHistory({ ...input, userMessage: input.text, companyId: "takamura_ai", sourceType: "user_message" });
        if (!saved?.success) throw new Error("Cannot record input while human is responding");
        if (current.state === "replied") await write(current, { state: "human", replyKey: "", replyDraft: "", history: "" });
        // A fixed offer receipt does not assign this conversation back to AI.
        if (acknowledgeHeld) await acknowledgeHeld();
        return;
      }

      const makeOffer = async (value) => {
        const summary = cleanSummary(value);
        if (!summary || !input.verified || !consentEnabled() || current?.summary ||
            related.some((row) => row.state === "forwarded" && row.targetId === current?.id)) return null;
        try {
          const time = now();
          const offered = await repo.add({
            id: randomUUID(), botId: input.botId, userId: input.userId, state: "offered",
            openedAt: time, updatedAt: time, eventId: input.eventId, summary,
          });
          return offerMessage(offered);
        } catch {
          console.error("handoff: LINE consent offer could not be saved");
          return null;
        }
      };
      const result = await (replyWithOffer && input.verified ? replyWithOffer(makeOffer) : autoReply());
      if (usesLineConsent(result?.currentEngine)) return result;
      if (current || result?.companyId !== "takamura_ai" || (operatorSelf && !(isHandoffConsent(input.text) && result.handoffRequested))) return result;

      const sendNow = !related.some(row => notificationQueued(row.notification)) &&
        notificationBudget.take([input.userId], 1);
      const ticket = await repo.add({
        id: randomUUID(), botId: input.botId, userId: input.userId, state: "pending",
        openedAt: now(), updatedAt: now(), eventId: input.eventId, notification: sendNow ? "pending" : "queued",
      });
      if (!sendNow) return result;
      try {
        const sent = await push(settings.operator, [{
          type: "text",
          text: `業務自動化の相談が1件入りました。\n${settings.origin}/operator/handoffs/${ticket.id}`,
        }]);
        await write(ticket, { notification: sent?.success ? "sent" : "failed" });
      } catch {
        console.error("handoff: initial notification could not be confirmed");
      }
      return result;
    });
  }

  async function answerOffer(input) {
    const settings = readConfig();
    if (!input.verified || !isLineId(input.userId) || !input.botId || !input.eventId) return null;
    const message = (text) => [{ type: "text", text }];
    if (!settings || !consentEnabled()) return message("現在、栄一さんへのLINE送信は利用できません。");
    const retry = (choice = "yes") => [{
      type: "text",
      text: choice === "yes"
        ? "栄一さんへの送信を確認できませんでした。もう一度「送る」を押すと確認できます。"
        : "送信を見送る操作を確認できませんでした。もう一度「今は送らない」を押してください。",
      quickReply: { items: [offerMessage({ id: input.offerId }).quickReply.items[choice === "yes" ? 0 : 1]] },
    }];
    return serial(async () => {
      try {
        const rows = (await repo.list()).filter((row) => row.botId === input.botId && row.userId === input.userId);
        const offer = rows.find((row) => row.id === input.offerId);
        const age = now() - Number(offer?.openedAt);
        if (!Number.isFinite(age) || age < 0 || age > TTL_MS) {
          return message("この確認は使えなくなりました。相談を続けて、次のご案内から選んでください。");
        }
        if (offer.state === "declined") return message("栄一さんへのLINE送信は見送りました。");
        if (offer.summary && (notificationQueued(offer.notification) || offer.notification === "batched")) {
          return message("相談を受け付けました。栄一さんには相談一覧をまとめて案内します。");
        }
        if (offer.summary && offer.notification === "sent") return message("相談の要点を栄一さんにLINEで送りました。");
        const latest = rows.findLast((row) => row.summary || row.state === "declined");
        if (latest?.id !== offer.id || !offer.summary ||
            !["offered", "pending", "human", "replied", "forwarded"].includes(offer.state)) {
          return message("この確認は使えなくなりました。いちばん新しい案内から選んでください。");
        }
        if (input.choice === "no") {
          if (offer.state !== "offered") return message("送信の手続きが始まっているため、取り消せません。");
          await write(offer, { state: "declined", summary: "" });
          return message("栄一さんには送りません。ここで相談を続けられます。");
        }
        if (input.choice !== "yes") return null;

        const sendNow = !rows.some(row => notificationQueued(row.notification)) &&
          notificationBudget.take([offer.userId], 1);
        let accepted = offer;
        if (offer.state === "offered") {
          const current = rows.findLast(active);
          accepted = await write(offer, {
            state: current ? "forwarded" : "pending",
            targetId: current?.id || offer.id,
            notification: sendNow ? "pending" : "queued",
          });
        }

        if (!sendNow) {
          // A previous attempt may already have been accepted by LINE. Keep its retry key.
          if (offer.state !== "offered") return retry();
          return message("相談を受け付けました。栄一さんには相談一覧をまとめて案内します。");
        }
        const sent = await push(settings.operator, [{
          type: "text",
          text: `栄一さんへの相談が届きました。\n\n相談の要点\n${accepted.summary}\n\n履歴・返信はこちら（ダッシュボード）\n${settings.origin}/operator/handoffs/${accepted.targetId}`,
        }], { retryKey: accepted.id });
        if (sent?.success) {
          await write(accepted, { notification: "sent" });
          return message("相談の要点を栄一さんにLINEで送りました。");
        }
        await write(accepted, { notification: "failed" });
        return retry();
      } catch {
        console.error("handoff: LINE consent processing could not be confirmed");
        return retry(input.choice);
      }
    });
  }

  // Keep batch membership and its LINE retry key together in Sheets.
  // A retry after a restart therefore uses the same payload and key.
  let flushRunning = false;
  async function flushQueuedNotifications() {
    const settings = readConfig();
    if (flushRunning || !settings || !consentEnabled()) return;
    flushRunning = true;
    try {
      await serial(async () => {
        const rows = await repo.list();
        const previous = rows.find(row => row.notification?.startsWith("batch:"));
        const queued = previous
          ? rows.filter(row => row.notification === previous.notification)
          : rows.filter(row => row.notification === "queued").slice(0, 25);
        if (!queued.length || !notificationBudget.take(queued.map(row => row.userId))) return;

        const batch = previous?.notification || `batch:${now()}:${randomUUID()}`;
        const [, startedAt, retryKey] = batch.split(":");
        if (previous && now() - startedAt >= 23 * 60 * 60_000) {
          await repo.updateMany(queued.map(row => ({ ...row, notification: "failed" })));
          return;
        }
        if (!previous) {
          await repo.updateMany(queued.map(row => ({ ...row, notification: batch })));
        }
        const sent = await push(settings.operator, [{
          type: "text",
          text: `LINE相談 ${queued.length}件をまとめてお知らせします。\n相談一覧\n${settings.origin}/operator/handoffs`,
        }], { retryKey });
        if (sent?.success) {
          await repo.updateMany(queued.map(row => ({ ...row, notification: "batched" })));
        }
      });
    } catch {
      console.error("handoff: queued notification could not be confirmed");
    } finally {
      flushRunning = false;
    }
  }

  async function list() {
    const rows = await repo.list();
    const forwarded = new Map(rows.filter(row => row.state === "forwarded").map(row => [row.targetId, row.notification]));
    return rows.filter(repository.isTicket).map(row => forwarded.has(row.id)
      ? { ...row, notification: forwarded.get(row.id) } : row);
  }
  async function one(id) {
    return (await repo.list()).find(row => row.id === id && repository.isTicket(row));
  }
  function error(code, message) {
    return { code, message };
  }

  function action(id, verb, incoming) {
    return serial(async () => {
      const row = await one(id);
      if (!row) return error(404, "相談が見つかりません。");
      if (verb === "claim" && row.state === "pending") {
        await write(row, { state: "human" });
        return { ok: true };
      }
      if ((verb === "release" && row.state === "replied") ||
          (verb === "unclaim" && row.state === "human")) {
        await write(row, { state: "closed" });
        return { ok: true };
      }
      if (verb !== "send" || row.state !== "human") return error(409, "現在の状態ではこの操作はできません。");

      const message = String(incoming || "").trim();
      if (!message || message.length > 5000) return error(400, "返信を1〜5000文字で入力してください。");
      if (row.replyKey && row.replyDraft !== message) {
        return error(409, "前回の送信結果が未確定です。同じ文面で送信を確認してください。");
      }
      const prepared = row.replyKey ? row : await write(row, { replyKey: randomUUID(), replyDraft: message });
      const result = await reply({
        botId: row.botId, userId: row.userId, message, companyId: "takamura_ai",
        retryKey: prepared.replyKey, mirror: false,
      });
      if (result?.success || result?.data?.delivered) {
        await write(prepared, { state: "replied", history: result.success ? "saved" : "failed" });
        return { ok: true };
      }

      const status = Number(result?.data?.lineResult?.status);
      // On a conclusive client rejection the operator can correct the message.
      if ([400, 401, 403, 404].includes(status)) {
        await write(prepared, { replyKey: "", replyDraft: "" });
      }
      return error(502, "LINE送信を確認できませんでした。返信済みにはしていません。");
    });
  }

  async function detail(id) {
    const rows = await repo.list();
    const row = rows.find(item => item.id === id && repository.isTicket(item));
    if (!row) return null;
    const forwarded = rows.findLast(item => item.state === "forwarded" && item.targetId === row.id);
    const result = await getHistory({ botId: row.botId, userId: row.userId, limit: 40 });
    if (!result?.success) throw new Error("Handoff conversation could not be read");
    return {
      row: forwarded ? { ...row, notification: forwarded.notification } : row,
      summary: forwarded?.summary || row.summary || "",
      items: (result.data?.items || []).filter((item) => ["user_message", "ai_reply", "admin_message"].includes(item.sourceType)),
    };
  }

  return { inbound, answerOffer, flushQueuedNotifications, list, detail, action };
}

module.exports = { config, dashboardCommand, createHandoffService, handoffService: createHandoffService() };
