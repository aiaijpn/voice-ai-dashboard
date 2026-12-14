# ADR-020 V40 共通FAQと下書きの分離

- 状態: Accepted
- 日付: 2026-12-14

## 決定

`voice-ai-data` の既存 `company_wiki` タブに共通FAQを持つ。会社別回答は既存の A:H のまま、共通FAQは J:O とする。

- J:O の列順は `company_id`, `company_name`, `question_pattern`, `normalized_question`, `answer_text`, `status`。`company_id=common` を必須とする。
- `question_pattern` は聞き方を `|` で区切る。`normalized_question` は代表質問。V40で文字幅・大文字小文字・空白・句読点を正規化し、いずれかと完全一致した回答だけを使う。
- V40のみ J:O を読む。V35/V37/V381 は従来の A:H のみを読み、共通FAQを候補にしない。
- `status=draft` は下書き。確認した行だけ `active` にするとV40で使える。異なる有効回答が同じ入力に一致した場合、共通FAQからは回答しない。
- 業務自動化・法律相談の受付、会社別Wikiの回答、会社がつながっている追質問が優先。共通FAQで回答した場合は会社を確定せず、未回答ストックにも追加しない。
- 共通FAQの読み取りが失敗した場合は、既存の会社別照会・聞き返しへ戻る。

## 初期登録と検証

2026-12-14 に `company_wiki!J2:O101` に100件を下書き登録。各行に代表質問と別の聞き方2つを用意した。A:H の既存の会社別回答は変更しない。

オフラインでは公開済み・下書き・旧エンジン・衝突・会社別優先を確認する。`/healthz` の `commonFaqV40: "active-only-v1"` でデプロイされたコードを識別する。実機確認には、確認済みの行を別途 `active` にする必要がある。
