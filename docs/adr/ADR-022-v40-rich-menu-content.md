# ADR-022 V40 リッチメニューの内容案内と追質問

- 状態: Accepted
- 対象: 交流会AIサポート【公式】のV40
- 確認日: 2026-12-15

## 決定

公開中のリッチメニュー6ページを根拠に、LINEでボタンを押さずに聞いた質問にも内容を返す。公開ページの本文を確認した上で整理した回答を `services/v40/richMenu/content.js` に記録する。リッチメニューの画像、リンク、公開ページ、会社別Wiki、共通FAQシートは変更しない。

- [AI活用事例](https://aiaijpn.github.io/sponsor-page/ai/cases.html)
- [AI豆知識](https://aiaijpn.github.io/sponsor-page/ai/tips.html)
- [仕事の困り事](https://aiaijpn.github.io/sponsor-page/ai/problems.html)
- [お試しサービス](https://aiaijpn.github.io/sponsor-page/ai/trial.html)
- [栄一について](https://aiaijpn.github.io/sponsor-page/ai/about.html)
- [相談する](https://aiaijpn.github.io/sponsor-page/ai/consult.html)

会社別Wikiで答えられる質問と既存の相談受付・有人対応を優先する。お試しや相談手順についての情報質問は、相談受付ではなく案内に回す。栄一のメニューと判断できる質問には、一般的な共通FAQに進む前にメニュー内容を返す。FAQと異なり、実績と架空の活用見本を分ける。空き、料金外の作業、有料申込みの成立などを推測しない。URLを求められた場合は該当メニューへのリンクが返る。

直前のAI返信に案内した項目を記録し、30分以内で間に別の会話がない追質問に限り引き継ぐ。記録は既存の `operator_memo` の専用接頭辞を使い、会社IDとしては保存しない。聞き返しや他の会社の話が挟まった場合は古い項目を復活させない。

## 更新・確認

公開ページを差し替えたときは、対応する回答データも同じ変更として確認する。回答を毎回ページから生成する方式は採用しない。

`node --test test/test-v40-rich-menu.js` で6メニューの言い換え、追質問、混同回避を確認する。配信では `/healthz` の `richMenuV40: "six-pages-v1"` を確認する。
