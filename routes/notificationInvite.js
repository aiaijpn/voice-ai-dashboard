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
    '<h2>通知連携の招待</h2>'+body+'<p><a href="/operator/notifications">通知設定へ戻る</a></p>',"notifications"));
  const fail=(res)=>wrap(res,503,'<p role="alert">招待の状態を確認できませんでした。時間をおいて、一覧を確認してください。</p>');
  router.get("/",async(req,res)=>{
    try {
      const {state,until}=await service.status();
      const stateText={empty:"未発行",pending:"招待済み・参加待ち",enrolled:"モニター1人が登録済み"}[state];
      return wrap(res,200,`<section class="card"><p>招待できるのは1人です。現在の状態：${esc(stateText)}</p>
        ${state==="pending" ? '<p>有効期限：'+esc(clock(until))+'（日本時間）</p>' : ""}
        ${state==="empty"
          ? '<form method="post" action="'+base+'/issue"><button class="primary">招待コマンドを発行</button></form>'
          : '<form method="post" action="'+base+'/clear"><button>招待・モニター登録を取り消す</button></form>'}
        <p>この段階ではChatGPTとの接続とLINE通知の送信は行いません。</p></section>`);
    } catch { return fail(res); }
  });
  router.post("/issue",async(req,res)=>{
    try {
      const result=await service.issue();
      if(result.state!=="issued") return res.redirect(303,base);
      return wrap(res,200,`<section class="card"><h3>この1行をモニター本人に渡してください</h3>
        <p><code style="overflow-wrap:anywhere">/通知招待 ${esc(result.key)}</code></p>
        <p>本人がLINE公式との1対1トークにこの1行を送信すると登録されます。招待は1回限りです。</p>
        <p>有効期限：${esc(clock(result.until))}（日本時間）。この画面を閉じると同じ招待コマンドは表示できません。</p>
        <p><a href="${base}">招待の状態を見る</a></p></section>`);
    } catch { return fail(res); }
  });
  router.post("/clear",async(req,res)=>{
    try { await service.clear(); return res.redirect(303,base); }
    catch { return fail(res); }
  });
  return router;
}
module.exports={createInviteUi,consumeInviteCommand};
