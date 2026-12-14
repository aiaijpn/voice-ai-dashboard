# ADR-024 — V51 相談の要点を栄一さんのLINEへ届ける

- 状態 — Accepted
- 日付 — 2026-12-15
- 関連 — [ADR-023（V50）](ADR-023-v50-context-first.md) ／ [従来の担当者対応](../handoff-phase02.md)

## 背景

V50は相談をまとめて引き継ぎを提案するが、栄一さんに届く従来通知は相談詳細へのリンクのみ。判断のたびにダッシュボードを開く必要がある。相談者が渡す内容を確認でき、栄一さんは個人LINEで対応の要否を判断できる形にする。

## 決定

- V51はV50の会話・用語説明を継承する。業務相談をまとめる場合だけ、助言とは別に利用者が話した要点を生成する。モデルは送信を決定しない。
- 公式LINEは「この相談の要点を、栄一さんにLINEで送りますか？」と、実際に送る文面をプレビューする。［送る］で表示した要点と認証付き詳細リンクだけを、既存の `HANDOFF_OPERATOR_LINE_ID` に送る。［今は送らない］では通知せず、AI相談を継続できる。通常のV51業務相談だけで従来の初回通知は送らない。チラシの番号受付は既存契約を維持する。
- ボタンは署名検証済みの1対1 LINE Webhookでのみ処理する。同じ利用者・同じボットの最新の案内に限り、30分間有効。送信先と本文はボタンから受け取らない。個人LINEへの通知だけでは担当者モードを開始しない。詳細・正式な手動返信・AI停止は従来のダッシュボードを使う。
- 送信前に `human_handoffs` へ要点と案内IDを保存する。未同意と辞退の行は相談一覧に出さない。辞退した要点は消す。同意時に既存の未完了相談があればその詳細リンクを再利用する。なければ未対応の相談を作る。
- 案内IDをLINEリトライキーとして使い、再押下・応答不明・再起動でも同じリクエストを再送する。LINE API受理後だけ「送りました」と返す。受理は実機到達・既読の確認ではない。既存のRender単一インスタンス内で状態更新を直列化する。
- `human_handoffs` の既存A〜K列は変更せず、初回にL/M列の見出しだけ補う。旧版の行を読み替えたりバックフィルしたりしない。

## 切替と確認

1. 既存の引き継ぎ設定と対象LINEチャネルを確認する。stagingでは、テスト用LINEの宛先が設定され、`LINE_PUSH_ENABLED=true` の場合だけプレビューを出す。
2. 起動時の既定値はV51。`/healthz` の `defaultConversationEngine` と `conversationV50Probe.lineSummary` を確認する。起動プローブは架空の相談を使い、通知も会話履歴の保存も行わない。個別のエンジン設定は既定値より優先されるため、必要に応じて `＊V51` に切り替え、`＊状態` で確認する。
3. スマホで業務相談を進め、［今は送らない］で通知が来ないことを確認する。別の相談で［送る］を選び、栄一さんの個人LINEへプレビューと同じ要点が届くことを確認する。ダッシュボードは開かず、通知本文だけで判断できることを実機合格条件とする。
4. 個別に戻すには `＊V50`。全体を戻すには `STARTUP_CONVERSATION_ENGINE=v50`。既出ボタンも含めてV51の新規LINE通知を止めるには `HANDOFF_V51_ENABLED=false` を設定する。

```sh
node --test --test-reporter=spec test/test-v51-line-handoff.js test/test-v50.js test/test-human-handoff.js test/test-automation-intake.js
```

外部LINE・Sheets・AIは模擬。既存Webhookから送信アダプタまでの接続、辞退・期限切れ・別ユーザー拒否、同じキーによる再試行、V50互換を検証する。

[LINE Quick Reply](https://developers.line.biz/ja/docs/messaging-api/using-quick-reply/) ／ [LINEリトライキー](https://developers.line.biz/ja/docs/messaging-api/retrying-api-request/)
