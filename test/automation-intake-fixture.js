"use strict";

// Offline fixture: company names and search tags mirror the relevant master entries.
const exact = "見積書の内容を、毎回Excelの請求書に打ち直しています。こういう作業も相談できますか？";
const law = "池田法律相談室の弁護士に、離婚の法律相談をしたいです。";
const HEADERS = ["company_id", "name", "short_name", "category", "tags", "show_in_ai", "active", "allow_fixed_theme"];
const companyRows = [
  HEADERS,
  ["ikeda_law", "池田法律相談室", "池田法律相談", "legal", "法律,法律相談,弁護士,法務,企業法務,契約,離婚,トラブル,顧問,法的相談", "TRUE", "TRUE", "TRUE"],
  ["takamura_ai", "AIインテグレーションの高村", "AIサービス高村", "ai", "AI,LINE,AI受付,チャット対応,問い合わせ対応,業務効率化,自動化,業務改善,業務自動化,AI活用,ヒアリング,導入支援,営業支援", "TRUE", "TRUE", "TRUE"],
  ["nishikawa_beauty", "西川ヘレン美容医療院", "美容西川", "beauty", "美容相談", "TRUE", "TRUE", "TRUE"],
  ["ogata_souzoku", "相続対策なら尾形", "相続の尾形", "inheritance", "相続相談", "TRUE", "TRUE", "TRUE"],
  ["kanai_suit", "オーダースーツの金井", "オーダースーツ金井", "suits", "スーツ,採寸", "TRUE", "TRUE", "TRUE"],
];
const state = { commonFaq: [], history: [], saved: [], ai: [], wiki: [], stock: [], line: [], read: [] };

function stub(id, exports) {
  const filename = require.resolve(id);
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
}

process.env.STARTUP_CONVERSATION_ENGINE ??= "v40";
process.env.SPREADSHEET_ID = "offline-fixture";
process.env.GOOGLE_SERVICE_ACCOUNT_JSON = "{}";
delete process.env.GOOGLE_SERVICE_ACCOUNT_FILE;
stub("googleapis", { google: {
  auth: { GoogleAuth: class {} },
  sheets: () => ({ spreadsheets: { values: {
    get: async ({ spreadsheetId, range }) => {
      if (spreadsheetId !== "offline-fixture" || !range.startsWith("company_master!")) throw new Error("Unexpected Sheets read");
      return { data: { values: companyRows } };
    },
  } } }),
} });
stub("../services/historyService", {
  getConversationHistory: async () => ({ success: true, data: { items: state.history } }),
  saveConversationHistory: async (row) => { state.saved.push(row); return { success: true }; },
});
stub("../services/companyWikiService", {
  getAllCompanyWikiItems: async () => [],
  readV40WikiItems: async () => ({ commonItems: state.commonFaq }),
  findCompanyWikiAnswer: async (input) => {
    state.wiki.push(input);
    if (input.companyId === "kanai_suit" && input.faqKey === "parking") {
      return { found: true, item: { answer_text: "専用駐車場はありません。" } };
    }
    if (input.companyId === "ikeda_law" && input.userQuestion === law) {
      return { found: true, item: { answer_text: "法律相談の受付についてご案内します。" } };
    }
    return { found: false };
  },
});
stub("../services/questionStockService", {
  getAllQuestionStockRows: async () => [],
  saveQuestionStock: async (input) => { state.stock.push(input); return { success: true }; },
});
stub("../services/v35/callV35Ai", {
  callV35Ai: async (input) => {
    state.ai.push(input);
    const answer = input.userPrompt.includes(law)
      ? { topicLabel: "池田法律相談", matchedCompanyId: "ikeda_law", replyMessage: "法律相談の受付についてご案内します。", judgement: "general_reply" }
      : { replyMessage: "詳細を教えてください。", judgement: "general_reply" };
    return { success: true, data: { aiRawText: JSON.stringify(answer) } };
  },
});

stub("../modules/lineSender", {
  markAsRead: async (token) => {
    if (token) state.read.push(token);
    return { success: true };
  },
  sendReply: async (token, messages) => {
    state.line.push({ token, messages });
    return { success: true };
  },
});

module.exports = { exact, law, state };
