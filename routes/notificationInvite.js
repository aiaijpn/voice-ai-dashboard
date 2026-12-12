"use strict";
const express = require("express");
const origin = require("../middleware/operatorOrigin");
const { esc, frame, clock } = require("../views/operator");
const { sendReply } = require("../modules/lineSender");
const { createNotificationStore } = require("../repositories/operatorNotificationRepository");
const { empty, valid, createPilot, commandHandler } = require("../notifications/invitePilot");

const pilot = createPilot({store:createNotificationStore({
  tabPrefix:"notification_invite_pilot", magic:"notification-invite-v1", initial:empty, validate:valid,
})});
const consumeInviteCommand = commandHandler({pilot,reply:sendReply});
const base = "/operator/notifications/invites";
function createInviteUi(service=pilot) {
  const router=express.Router();
  router.use(origin);
  const wrap=(res,status,body)=>res.status(status).send(frame("通知連携の招待",
    '<h2>通知連携の招待</h2>'+body+'<p><a href="/operator/notifications">通知設定へ戻る</a></p>',"invites"));
  const fail=(res)=>wrap(res,503,'<p role="alert">招待の状態を確認できませんでした。時間をおいて、一覧を確認してください。</p>');
  router.get("/",async(req,res)=>{
    try {
      const {entries,limit,available}=await service.status();
      const cards=entries.map(({id,state,until})=>`<section class="card">
        <h3>招待番号 ${esc(id)}</h3>
        <p>${state==="enrolled" ? "登録済み" : "招待済み・参加待ち"}</p>
        ${state==="pending" ? '<p>有効期限：'+esc(clock(until))+'（日本時間）</p>' : ""}
        <form method="post" action="${base}/clear/${esc(id)}"><button>${state==="enrolled" ? "このモニター登録を取り消す" : "この招待を取り消す"}</button></form></section>`).join("");
      return wrap(res,200,`<section class="card"><p>使用中 ${esc(entries.length)} / ${esc(limit)} 枠（空き ${esc(available)} 枠）</p>
        <p>招待待ちと登録済みの合計です。新規の招待は発行から72時間有効です。</p>
        ${available > 0 ? '<form method="post" action="'+base+'/issue"><button class="primary">招待コマンドを発行</button></form>' : '<p>空き枠はありません。</p>'}
        <p>この段階ではChatGPTとの接続とLINE通知の送信は行いません。</p></section>${cards}`);
    } catch { return fail(res); }
  });
  router.post("/issue",async(req,res)=>{
    try {
      const result=await service.issue();
      if(result.state!=="issued") return res.redirect(303,base);
      return wrap(res,200,`<section class="card"><h3>この1行をモニター本人に渡してください</h3>
        <p>招待番号：${esc(result.id)}</p>
        <p><code style="overflow-wrap:anywhere">/通知招待 ${esc(result.key)}</code></p>
        <p>本人がLINE公式との1対1トークにこの1行を送信すると登録されます。招待は1回限りです。</p>
        <p>有効期限：${esc(clock(result.until))}（日本時間）。この画面を閉じると同じ招待コマンドは表示できません。</p>
        <p><a href="${base}">招待の状態を見る</a></p></section>`);
    } catch { return fail(res); }
  });
  router.post("/clear/:id",async(req,res)=>{
    try { await service.clear(req.params.id); return res.redirect(303,base); }
    catch { return fail(res); }
  });
  return router;
}
module.exports={createInviteUi,consumeInviteCommand};
