"use strict";

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[c]);
const tones = { polite: "丁寧", casual: "カジュアル", sales: "営業寄り", gentle: "やさしい" };
const style = `
:root{--deep:#123b35;--ink:#172e2a;--muted:#536660;--paper:#f5f4ed;--light:#fffefa;--line:#d9e0d8}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.55 system-ui,sans-serif}
.wrap{max-width:760px;margin:auto;padding:0 18px}.mast{background:var(--deep);color:#fff;border-bottom:4px solid #c59a59;padding:22px 0}.mast strong{color:#dfede6;font-size:13px;letter-spacing:.08em}.mast h1{margin:8px 0 0;font-size:clamp(26px,6.3vw,36px);line-height:1.35}
.mastbar{display:flex;align-items:center;justify-content:space-between;gap:10px}.mastlinks{display:flex;gap:8px;align-items:center}.mastlinks>a,.menu summary{color:#fff;border:1px solid #86a49a;border-radius:8px;min-height:44px;display:flex;align-items:center;justify-content:center;padding:5px 10px;text-decoration:none;font-size:13px;font-weight:700;white-space:nowrap}.mast nav.mastlinks{margin-top:9px}.mastlinks>a[aria-current]{background:#fff;color:var(--deep)}.menu{position:relative}.menu summary{width:44px;list-style:none;padding:0}.menu summary::-webkit-details-marker{display:none}.menu[open] summary{background:#28564a}.menu summary svg{width:21px;height:21px}.menu nav{position:absolute;z-index:5;right:0;top:51px;width:min(250px,calc(100vw - 36px));padding:5px;border:1px solid var(--line);background:var(--light);border-radius:10px;box-shadow:0 7px 18px #172e2a28}.menu nav a{display:flex;align-items:center;min-height:44px;padding:6px 10px;border-radius:6px}.menu nav a[aria-current]{background:#e4efe7;font-weight:700}
.tabs{display:grid;grid-template-columns:repeat(3,1fr);gap:4px;padding:4px;margin:15px 0 20px;border-radius:12px;background:#e6ebe3}.tabs a{justify-content:center;padding:6px 4px;font-size:14px}.tabs a[aria-current=page]{background:var(--deep);color:white}
a{color:var(--deep)}button,.btn,.tabs a{min-height:44px;border-radius:8px;text-decoration:none;font:inherit;font-weight:700;display:inline-flex;align-items:center}
button,.btn{cursor:pointer;padding:8px 12px;background:var(--light);border:1px solid #aebfb5;color:var(--deep);text-align:left}.primary{background:var(--deep);color:#fff;border-color:var(--deep)}.wide{display:flex;width:100%;justify-content:space-between}
.card{background:var(--light);border:1px solid var(--line);border-radius:13px;padding:15px;margin:0 0 12px}.lead{border-left:4px solid #4a7866}.short{display:flex;gap:10px;justify-content:space-between;align-items:center}.short .btn{flex-shrink:0}
h2,h3{margin:0 0 6px;line-height:1.35}h2{font-size:22px}h3{font-size:17px}p{margin:0 0 12px}.sub,.hint,small{color:var(--muted);font-size:14px}.pill{background:#e4efe7;color:var(--deep);padding:2px 9px;border-radius:20px;font-size:13px;display:inline-block}.label{font-weight:700;display:block;margin:0 0 10px}
input:not([type=checkbox]):not([type=hidden]),select,textarea{display:block;width:100%;padding:8px 10px;font:inherit;color:var(--ink);background:white;border:1px solid #aebfb5;border-radius:8px;margin:3px 0 0}textarea{resize:vertical}.warning{background:#fffbf3;border-color:#d8ba91}.status{background:#e4efe7;border-radius:8px;padding:9px 12px}.choices{max-height:300px;overflow:auto;border:1px solid var(--line);border-radius:8px;margin:5px 0 13px}.choice{padding:9px 10px;display:flex;gap:10px;min-height:44px;align-items:center;overflow-wrap:anywhere}.choice+.choice{border-top:1px solid var(--line)}.choice small{display:block}.choice input{width:19px;height:19px;flex:none}
.history-link{display:block;text-decoration:none;color:var(--ink);overflow-wrap:anywhere}.history-link:hover{border-color:#739688}.history-line{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:4px 9px}.history-link .history-meta{margin:4px 0}.history-link .excerpt{margin:7px 0 0}.conversation-item{padding:11px 0}.conversation-item+.conversation-item{border-top:1px solid var(--line)}.conversation-item p{margin:0 0 4px}.conversation-item p small{margin-left:8px}.pager{display:flex;justify-content:space-between;gap:8px;align-items:center;margin:12px 0}.pager form{margin:0}
summary{cursor:pointer;font-weight:700;padding:6px 0}article,li,pre{overflow-wrap:anywhere}pre,.message{white-space:pre-wrap;font:inherit}footer{margin:18px 0;padding:12px 0;border-top:1px solid var(--line);color:var(--muted);font-size:12px}.stack>*{margin:0 0 10px}.contacts-list{padding-left:20px}.contacts-list li{margin:7px 0}:focus-visible{outline:3px solid #a87529;outline-offset:2px}
`;
function frame(title, content, active = "support") {
  const menu = [["home", "/operator", "ダッシュボードトップ"], ["handoffs", "/operator/handoffs", "業務自動化相談の対応一覧"], ["history", "/operator/conversations", "ユーザー別会話履歴"], ["message", "/operator/messages", "メッセージ"], ["settings", "/operator/settings", "設定"], ["notifications", "/operator/notifications", "自分宛て通知"], ["invites", "/operator/notifications/invites", "通知連携の招待"]];
  const nav = [["support", "/operator?view=line", "相談対応"], ["message", "/operator/messages", "メッセージ"], ["settings", "/operator/settings", "設定"]];
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}｜栄一 LINE公式</title><style>${style}</style></head><body>
<header class="mast"><div class="wrap"><div class="mastbar"><strong>栄一 LINE公式</strong><div class="mastlinks">
<a href="/operator">トップへ</a><details class="menu" id="operator-menu"><summary aria-label="メニュー"><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 5h18M3 12h18M3 19h18"/></svg></summary>
<nav aria-label="全画面メニュー">${menu.map(([id,url,label]) => `<a href="${url}"${id === active ? ' aria-current="page"' : ""}>${label}</a>`).join("")}</nav></details></div></div>
<h1>運用ダッシュボード</h1><nav class="mastlinks" aria-label="トップ切り替え">
<a href="/operator/action/">栄一行動</a><a aria-current="page" href="/operator?view=line">LINE管理</a></nav></div></header>
<main class="wrap"><nav class="tabs" aria-label="管理メニュー">${nav.map(([id,url,label]) => `<a href="${url}"${(id === active || id === "support" && ["home","history","handoffs"].includes(active)) ? ' aria-current="page"' : ""}>${label}</a>`).join("")}</nav>
${content}<footer>栄一 LINE公式 ・ 管理者用</footer></main>
<script id="operator-nav-behavior">(()=>{const menu=document.getElementById("operator-menu");document.addEventListener("click",e=>{if(menu.open&&!menu.contains(e.target))menu.open=false;});document.addEventListener("keydown",e=>{if(menu.open&&e.key==="Escape"){menu.open=false;menu.querySelector("summary").focus();}});})();</script></body></html>`;
}
const field = (title, name, value = "", max = 100) => `<label class="label">${esc(title)}<input name="${name}" value="${esc(value)}" maxlength="${max}" required></label>`;
const message = () => '<label class="label">メッセージ<textarea name="message" rows="4" maxlength="5000" required></textarea></label>';
const contactLabel = (r) => r.alias ? `${r.alias}（${r.botId} · …${r.userId.slice(-6)}）` : `${r.botId} · …${r.userId.slice(-6)}`;
const pill = (str) => `<span class="pill">${esc(str)}</span>`;

const dateFormat = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo", dateStyle: "short", timeStyle: "short",
});
function clock(value) {
  const date = new Date(Number(value) || 0);
  return Number.isFinite(date.getTime()) && date.getTime() > 0 ? dateFormat.format(date) : "日時不明";
}
function conversation(items, userLabel = "相談者") {
  const who = { user_message: userLabel, ai_reply: "AI", admin_message: "栄一" };
  return items.filter((m) => Object.hasOwn(who, m.sourceType)).map((m) =>
    `<div class="conversation-item"><p><strong>${esc(who[m.sourceType])}</strong> <small>${esc(clock(m.timestamp))}</small></p>
    <article class="message">${esc(m.text ?? (m.userMessage || m.aiReply))}</article></div>`).join("") ||
    "<p>会話履歴が見つかりません。</p>";
}

module.exports = { esc, frame, field, message, contactLabel, pill, tones, clock, conversation };
