"use strict";
const express = require("express");
const { randomUUID } = require("node:crypto");
const origin = require("../middleware/operatorOrigin");
const { esc, frame, clock } = require("../views/operator");
const { sendReply, sendPush } = require("../modules/lineSender");
const { contacts, validContact, keyOf } = require("../repositories/operatorContacts");
const { createNotificationStore } = require("../repositories/operatorNotificationRepository");
const { empty, valid, createPilot, commandHandler, recipientFingerprint, deadlineInput, formatDeadline } = require("../notifications/invitePilot");

const {createMonitorDelivery,connectionCommand} = require("../notifications/monitorDelivery");

const inviteStore=createNotificationStore({
  tabPrefix:"notification_invite_pilot", magic:"notification-invite-v1", initial:empty, validate:valid,
});
const pilot = createPilot({store:inviteStore});
const monitorDelivery=createMonitorDelivery({store:inviteStore,deliver:async(id,text,retryKey)=>
  (await sendPush(id,[{type:"text",text}],{retryKey})).success===true});
const consumeConnectionCommand=connectionCommand(monitorDelivery,sendReply);
const consumeInviteCommand = commandHandler({pilot,reply:sendReply});
const base = "/operator/notifications/invites";
const intro = "ChatGPT–LINE通知連携のモニターにご招待します。";
const instructions = "登録するには、下の招待コマンドか、コード部分だけをこのトークに送り返してください。招待は発行から72時間、1回限りです。今回はモニター登録のみです。";
const inviteMessage = (key) => `${intro}\n\n${instructions}\n\n/通知招待 ${key}`;
const messages = new Map([
  ["deadline_saved","試用の利用期限を保存しました。LINEの登録案内にも反映されます。"],
  ["deadline_invalid","日本時間で、現在より後の年月日と時刻を指定してください。"],
  ["limit_saved","試用期間の通知上限を保存しました。これまでの使用数はそのままです。"],
  ["limit_invalid","通知上限は1以上の整数で入力してください。"],
  ["accepted","LINEが招待を受け付けました。登録状況は下の一覧で確認できます。"],
  ["uncertain","LINE受付を確認できません。二重送信を避けるため自動で再送しません。一覧と相手側の受信を確認してください。"],
  ["already","この相手には有効な招待かモニター登録があります。新たには送信していません。"],
  ["full","空き枠がありません。送信していません。"],
  ["invalid","宛先帳の、このLINE公式に属する相手を1人選び直してください。送信していません。"],
  ["cleared","招待またはモニター登録を取り消しました。"],
  ["unchanged","取り消しませんでした。送信中の場合は一覧が更新されてから確認してください。"],
]);
const inviteStyle = `<style>
#invite-send .invite-preview {margin:0; overflow-wrap:anywhere; white-space:pre-wrap}
#invite-send .invite-choices {max-height:230px; overflow:auto}
#invite-send .invite-choice {display:flex; align-items:center; gap:10px; min-height:48px; padding:7px 10px}
#invite-send .invite-choice[hidden], #invite-send [hidden] {display:none}
#invite-send .invite-choice input[type=checkbox] {width:20px; height:20px; margin:0; flex:0 0 20px; accent-color:var(--deep)}
#invite-send .invite-contact {display:block; min-width:0; color:var(--ink); overflow-wrap:anywhere}
#invite-send .invite-contact strong, #invite-send .invite-contact small {display:block}
#invite-send .invite-selection {margin:8px 0}
#invite-submit {min-height:44px}
</style>`;
const lookup = `<script>(() => {
  const form=document.getElementById("invite-send"), search=document.getElementById("invite-search");
  if(!form || !search) return;
  const rows=[...form.querySelectorAll(".invite-choice")];
  const empty=document.getElementById("invite-no-match");
  const pick=document.getElementById("invite-recipient-label"), submit=document.getElementById("invite-submit");
  function update(){
    const query=search.value.trim().toLocaleLowerCase(), current=form.querySelector("input[name=recipient]:checked");
    for(const row of rows) row.hidden=!row.querySelector("input").checked && !row.textContent.toLocaleLowerCase().includes(query);
    if(empty) empty.hidden=rows.some(row=>!row.hidden);
    pick.textContent=current ? current.dataset.label : "未選択";
    if(submit) submit.disabled=!current;
  }
  search.addEventListener("input",update);
  form.addEventListener("change",({target})=>{
    if(target.name==="recipient" && target.checked){
      for(const row of rows){
        const input=row.querySelector("input");
        if(input!==target) input.checked=false;
      }
    }
    update();
  });
  form.addEventListener("submit",()=>{if(submit) submit.disabled=true;});
  update();
})();</script>`;

function createInviteUi(service=pilot,{
  book=contacts, send=sendPush,
  botId=()=>process.env.BOT_ID?.trim() || "voice-ai-dashboard",
}={}) {
  const router=express.Router();
  router.use(origin);
  const wrap=(res,status,body)=>res.status(status).send(frame("通知連携の招待",
    '<h2>通知連携の招待</h2>'+body+'<p><a href="/operator/notifications">通知設定へ戻る</a></p>',"invites"));
  const fail=(res)=>wrap(res,503,'<p role="alert">処理の結果を確認できませんでした。送信をやり直す前に、<a href="'+base+'">招待の一覧</a>を確認してください。</p>');
  const result=(res,code)=>res.redirect(303,base+"?result="+encodeURIComponent(code)+"#invite-result");
  const availableContacts=async()=>(await book.list())
    .filter(r=>validContact(r) && r.botId===botId())
    .sort((a,b)=>a.alias.localeCompare(b.alias,"ja"));
  router.get("/",async(req,res)=>{
    try {
      const [{entries,limit,available,trial},people]=await Promise.all([
        service.status(),availableContacts().catch(()=>null),
      ]);
      const used = new Set(entries.map(({target})=>target).filter(Boolean));
      const names=new Map((people||[]).map(r=>[recipientFingerprint(r.userId),r.alias]));
      const choices=(people||[]).map(r=>{
        const reserved=used.has(recipientFingerprint(r.userId));
        return `<label class="choice invite-choice"><input type="checkbox" name="recipient" value="${esc(keyOf(r))}" data-label="${esc(r.alias)}"${reserved?" disabled":""}>
          <span class="invite-contact"><strong>${esc(r.alias)}</strong><small>${esc(r.botId)} · …${esc(r.userId.slice(-6))}${reserved?" · 招待状況を確認":""}</small></span></label>`;
      }).join("");
      const cards=entries.map(({id,state,until,target,delivery})=>{
        const deliveryText={sending:"送信処理中",accepted:"LINE受付済み",uncertain:"LINE受付を確認できません"}[delivery] ||
          "手動発行・送信は未確認";
        return `<section class="card">
          <h3>${esc(names.get(target) || "招待番号 "+id)}</h3>
          ${names.has(target)?'<p class="sub">招待番号 '+esc(id)+'</p>':""}
          <p>${state==="enrolled" ? "登録済み" : "参加待ち"} · ${esc(deliveryText)}</p>
          ${state==="pending" ? '<p>有効期限：'+esc(clock(until))+'（日本時間）</p>' : ""}
          ${delivery==="sending" ? "" : `<form method="post" action="${base}/clear/${esc(id)}"><button>${state==="enrolled" ? "このモニター登録を取り消す" : "この招待を取り消す"}</button></form>`}</section>`;
      }).join("");
      return wrap(res,200,`${inviteStyle}
        <p class="sub">招待専用の画面です。通常のメッセージ送信とは別です。</p>
        <div id="invite-result">${messages.has(req.query.result) && !["deadline_saved","deadline_invalid","limit_saved","limit_invalid"].includes(req.query.result)?'<p role="status" class="status">'+esc(messages.get(req.query.result))+'</p>':""}</div>
        <p class="status">使用中 ${esc(entries.length)} / ${esc(limit)} 枠（空き ${esc(available)} 枠）</p>
        <p class="sub">試用の利用期限：${trial.deadline?esc(formatDeadline(trial.deadline)):"未設定"}${trial.expired?"（終了）":""}　<a href="#invite-trial-settings">設定を開く</a></p>
        <form id="invite-send" method="post" action="${base}/send">
        <section class="card lead" aria-labelledby="invite-preview-title"><h3 id="invite-preview-title">1. 送信する招待文</h3>
        <pre class="invite-preview">${esc(inviteMessage("［送信時に個別コードを発行］"))}</pre></section>
        <section class="card"><h3>2. 名簿から1人選んで送る</h3>
        ${choices ? `<label class="label">名前・Bot ID・ID末尾で検索（任意）<input id="invite-search" type="search" placeholder="空欄のままで名簿を表示"></label>
          <div class="choices invite-choices" role="group" aria-label="招待先名簿">${choices}</div>
          <p id="invite-no-match" class="sub" hidden>検索条件に合う人はいません。</p>` :
          '<p class="sub">'+(people?"このLINE公式の宛先帳に登録済みの相手がいません。":"宛先帳を読み込めません。時間をおいて開き直してください。")+'</p>'}
        <p class="invite-selection" aria-live="polite">招待先：<strong id="invite-recipient-label">未選択</strong></p>
        ${choices && available>0?'<button id="invite-submit" class="primary">この1人に招待を発行して送る</button>':""}
        <p class="sub">${available?"参加登録の招待を送ります。接続の許可はモニター本人が行います。":"空き枠がありません。"}</p></section></form>
        <h3>3. 招待と登録の状況を見る</h3>${cards || '<p>有効な招待・登録はまだありません。</p>'}
        <section class="card" id="invite-trial-settings"><h3>試用の利用期限・通知上限</h3>
        ${["deadline_saved","deadline_invalid","limit_saved","limit_invalid"].includes(req.query.result)?'<p role="status" class="status">'+esc(messages.get(req.query.result))+'</p>':""}
        <p class="sub">全モニター共通。登録返信にはここで指定した日時を案内します。招待コードの有効期限とは別です。</p>
        <form method="post" action="${base}/trial-deadline">
          <label class="label">利用期限（日本時間）<input type="datetime-local" name="deadline" value="${esc(deadlineInput(trial.deadline))}" required></label>
          <button>利用期限を保存</button>
        </form>
        <form method="post" action="${base}/trial-limit">
          <label class="label">試用期間中の通知上限（1人あたり）<input type="number" name="limit" min="1" step="1" value="${esc(trial.limit)}" required aria-describedby="trial-limit-note"></label>
          <p class="sub" id="trial-limit-note">全モニター共通。変更はすぐ適用され、これまでの使用数はリセットされません。LINE公式側の送信上限は変わりません。</p>
          <button>通知上限を保存</button></form></section>
        ${available>0?`<section class="card"><details><summary>コードだけを手動で発行</summary>
        <p class="sub">LINE公式からは送信しません。個別送信を使えない場合の方法です。</p>
        <form method="post" action="${base}/issue"><button>招待コマンドを発行</button></form></details></section>`:""}${lookup}`);
    } catch { return fail(res); }
  });
  router.post("/trial-deadline",async(req,res)=>{
    try {
      const applied = await service.changeDeadline(req.body?.deadline);
      return res.redirect(303,base+"?result="+(applied?"deadline_saved":"deadline_invalid")+"#invite-trial-settings");
    } catch { return fail(res); }
  });
  router.post("/trial-limit",async(req,res)=>{
    try {
      const applied = await service.changeNotificationLimit(req.body?.limit);
      return res.redirect(303,base+"?result="+(applied?"limit_saved":"limit_invalid")+"#invite-trial-settings");
    } catch { return fail(res); }
  });
  router.post("/send",async(req,res)=>{
    try {
      const selection=req.body?.recipient;
      if (typeof selection !== "string" || selection.length > 160) return result(res,"invalid");
      const recipient=(await availableContacts()).find(r=>keyOf(r)===selection);
      if (!recipient) return result(res,"invalid");
      const issued=await service.issue(recipient.userId);
      if (issued.state!=="issued") return result(res,issued.state);
      const outcome=await Promise.resolve().then(()=>send(recipient.userId,[
        {type:"text",text:inviteMessage(issued.key)},
      ],{retryKey:randomUUID()})).catch(()=>null);
      const accepted=outcome?.success===true;
      if (!await service.finishDelivery(issued.id,accepted)) return result(res,"uncertain");
      return result(res,accepted?"accepted":"uncertain");
    } catch { return fail(res); }
  });
  router.post("/issue",async(req,res)=>{
    try {
      const issued=await service.issue();
      if(issued.state!=="issued") return result(res,issued.state);
      return wrap(res,200,`<section class="card"><h3>この1行をモニター本人に渡してください</h3>
        <p>招待番号：${esc(issued.id)}</p>
        <p><code style="overflow-wrap:anywhere">/通知招待 ${esc(issued.key)}</code></p>
        <p>本人がLINE公式との1対1トークにこの1行を送信すると登録されます。招待は1回限りです。</p>
        <p>有効期限：${esc(clock(issued.until))}（日本時間）。この画面を閉じると同じ招待コマンドは表示できません。</p>
        <p><a href="${base}">招待の状態を見る</a></p></section>`);
    } catch { return fail(res); }
  });
  router.post("/clear/:id",async(req,res)=>{
    try { return result(res,await service.clear(req.params.id)?"cleared":"unchanged"); }
    catch { return fail(res); }
  });
  return router;
}
module.exports={createInviteUi,consumeInviteCommand,consumeConnectionCommand,monitorDelivery};
