# 栄一 LINE公式・運用ダッシュボード

入口は従来と同じ `/operator`。相談一覧・詳細・引き継ぎ解除には従来のURLと動作を使う。

- 相談詳細の「この人を宛先帳に登録」でBot IDとLINEユーザーIDを引き継ぐ。引き継ぎ中の正式返信は引き続き相談詳細で行う。
- メッセージ画面では名前で1〜20名選択できる。送信確定前に宛先と文面を表示し、確定後は相手ごとにLINE受付と履歴保存の結果を表示する。全員配信は折りたたんだ別の機能。
- 宛先帳は既存の運用用スプレッドシートの `operator_contacts` に保存する。初回の名前登録時にだけタブを作る。呼び名をLINEに送信しない。スプレッドシート自体の閲覧権限は既存の共有設定に従う。
- 確認画面は10分有効・単一インスタンス内で一度限り。再起動や結果が未確認の場合は、会話履歴と配信状況を先に確認する。

トップと画面右上のメニューは管理画面共通。ユーザー別会話履歴は現在のLINE Botの保存済み会話を相手ごとにまとめ、呼び名・ID末尾・会話本文で検索できる。相談がなくても、履歴詳細から宛先帳に登録できる。会話や相談の状態は変更しない。LINE公式に友だち登録だけして、履歴が保存されていない人は表示しない。

検証は `node --test test/test-operator-history.js test/test-operator-dashboard.js test/test-human-handoff.js test/test-automation-intake.js`。Renderで `/healthz` の `operatorDashboard: "user-history-v1"` と `/operator` の認証を確認する。切り戻しは今回のマージを取り消して再デプロイする。旧版は宛先帳タブを参照しないため、切り戻しで宛先帳を削除しない。

## 栄一行動

管理画面の「栄一行動」と「LINE管理」で切り替える。入口 `/operator` は初回にLINE管理を表示し、起動時の画面はブラウザごとに保存する。LINE管理の直接入口は `/operator?view=line`。

台帳は管理画面の認証内で利用する。`ACTION_SPREADSHEET_ID` を設定した場合はそのシート、未設定なら既存の `SPREADSHEET_ID` に保存する。同じサービスアカウントに追加先への編集権限が必要。利用開始前に保存先の共有範囲を確認する。初回保存で `operator_action_board` タブを作る。タブはアプリから更新する。リビジョンによる競合防止は単一のアプリインスタンス内で動作する。

AIからの台帳参照やLINEへの自動通知は今後の機能。検証は `node --test test/test-action-board.js test/test-operator-dashboard.js test/test-operator-history.js`。
