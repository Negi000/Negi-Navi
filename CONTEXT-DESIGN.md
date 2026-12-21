# Navi が会話を思い出し、答え切るための設計

## 結論

**保存できる量、今の判断に必要な情報、推論に使える量、相手に見せる長さを別々に管理する。** たとえば「通話は北館で決定」の後に表示色と表示順を相談すると、今の自動会話は北館の発言を履歴から外す。出力を増やしても場所は復元できない。逆に必要な条件が全部入っていても、推論だけで上限に達すれば返事が届かない。

今回実装したのは Teams の OpenAI 連携で上限を選べる設定と、OpenAI の未完了応答を破棄する修正。下記の履歴選択・要約・再試行は設計案。実会話の新たな共有、外部サービスの追加、常駐処理は行っていない。

## 既存経路の違いと再現

| 経路 | 今回参照できる範囲 | 応答の扱い |
|---|---|---|
| [本人向け自動会話](src/dialogue.ts#L133) | 学習中は案件・モード別の未アーカイブの直近30分から2往復を取得し、各組600文字以内等で選別。共有と学習が有効なら条件を満たす記憶2件、関連エピソード先頭1件も候補。指示と入力が4,600文字を超えると古い履歴、記憶の順に減らす | 感情への応答256、会話320、相談640トークン等。応答検査とローカル代替あり |
| [本人向け手動会話](src/core.ts#L946) | 同一案件・モードの直近4往復に加え、好み、目標、関連記憶等。日誌の共有は別設定 | OpenAI の既定出力は1,200。従来は cap 引数を省略すると incomplete 検査も省略。今回修正 |
| [Teams 自律返信](src/team-activity.ts#L59) | 新しい明示宛先付き親投稿1件。人格は一人称・口調・価値観等の分類。個人の記憶や他人の返信を補わない | OpenAI は本文600または1,800文字、出力384〜8,192の選択制。投稿は一行200文字以内。既定は従来どおり |
| [Teams 引用確認](src/quote-review.ts) | 許可された親と返信の計4件まで。引用と質問の JSON は600文字まで | 確認専用。上の設定変更で引用の送信許可は発生しない |

[再現試験](test/dialogue.test.ts)で端末のDBに3往復を作成。外部通信を模した取得先に渡るのは末尾2件だけで、31分後の history は空でも元の決定はDBに残った。これは履歴欄の観測であり、[日誌の検索](src/companion.ts#L300)や別の記憶経路から同じ事実を得られる場合もある。履歴の件数制限後に安全検査するため、直近の対象外発言が候補枠を消費する点にも注意する。

## 公式実装との比較

調査対象は OpenClaw の `9caad01fa4`、Nous Research の Hermes Agent の `fc4f36c73b`。いずれも取得時のリポジトリの既定ブランチ。以下はコードと公式ガイドの静的確認。両製品を起動して速度や品質を比較した結果ではない。

### OpenClaw

- [記憶の階層](https://github.com/openclaw/openclaw/blob/9caad01fa403e365635567296f1c830f9a00ab50/docs/concepts/memory.md#L34)では USER.md に現在の好み、MEMORY.md に継続的な決定等、日別ファイルに詳細を置く。日誌を毎回すべて渡さず、[検索と原文取得](https://github.com/openclaw/openclaw/blob/9caad01fa403e365635567296f1c830f9a00ab50/docs/concepts/memory.md#L176)を分ける。Navi も訂正済みの値と変更履歴を分離し、検索時に現行版を優先する。
- [圧縮の境界](https://github.com/openclaw/openclaw/blob/9caad01fa403e365635567296f1c830f9a00ab50/packages/ai/src/utils/compaction-threshold.ts#L1)は基本的に「窓の85%」と「窓から予約分を引いた値」の小さい方で、最小閾値指定等を反映する。[リクエスト見積もり](https://github.com/openclaw/openclaw/blob/9caad01fa403e365635567296f1c830f9a00ab50/src/agents/sessions/compaction/request-budget.ts#L29)は固定費、未処理の入力、履歴を分計する。85%は会話を毎回そこまで詰める目標ではない。
- [古いツール出力の間引き](https://github.com/openclaw/openclaw/blob/9caad01fa403e365635567296f1c830f9a00ab50/docs/concepts/session-pruning.md#L9)と[会話の要約](https://github.com/openclaw/openclaw/blob/9caad01fa403e365635567296f1c830f9a00ab50/docs/concepts/compaction.md#L74)は別処理。直近を原文で残し、古い部分の要約から検索で原文に戻れる。履歴編集や分岐変更で古い処理結果を適用しない。圧縮前の記憶保存や待機中の要約は追加費用を生む。Teams では共有履歴の管理は Teams に残し、Navi に全投稿の複製を作らない。
- [未完了応答の復旧](https://github.com/openclaw/openclaw/blob/9caad01fa403e365635567296f1c830f9a00ab50/src/agents/embedded-agent-runner/run/incomplete-turn-recovery.ts#L62)は推論のみと空応答を区別し、既定の再試行限度をそれぞれ2と1に設定。再実行の安全性や直前の実行状態を考慮する。出力上限で中断したツール呼び出しにも専用の扱いがある。

### Hermes Agent

- [記憶ガイド](https://github.com/NousResearch/hermes-agent/blob/fc4f36c73b97825ed447efaf89a07ebb327d0638/apps/docs/content/en/user-guide/features/memory.md#L15)では既定の MEMORY.md が2,200文字、USER.md が1,375文字。開始時のスナップショットを固定してキャッシュを活用する。永続記憶の上限超過時は編集が必要。会話の圧縮とは別処理。[過去セッションの検索](https://github.com/NousResearch/hermes-agent/blob/fc4f36c73b97825ed447efaf89a07ebb327d0638/tools/session_search_tool.py#L1)は SQLite の全文検索、派生元による重複除去、該当部分の読み込みを組み合わせる。
- [ContextEngine](https://github.com/NousResearch/hermes-agent/blob/fc4f36c73b97825ed447efaf89a07ebb327d0638/agent/context_engine/contract.py#L203)は利用量更新、圧縮の判定、ツール出力の削減、今回の入力の選択に境界を置く。[圧縮閾値](https://github.com/NousResearch/hermes-agent/blob/fc4f36c73b97825ed447efaf89a07ebb327d0638/agent/context_compressor.py#L2522)は出力予約を考慮した入力枠と設定比率を使う。コンストラクタの既定比率は0.50で、設定や窓の大きさで変わる。
- [圧縮対象の決定](https://github.com/NousResearch/hermes-agent/blob/fc4f36c73b97825ed447efaf89a07ebb327d0638/agent/context_compressor_window.py#L154)では冒頭と末尾を保護し、[古いツール結果の削減と中間部の要約](https://github.com/NousResearch/hermes-agent/blob/fc4f36c73b97825ed447efaf89a07ebb327d0638/agent/context_compressor.py#L1)を行う。初期目的と直近の訂正を両方維持できる。数値・日付の正しさは要約だけでは保証できない。
- [Codex 経路の未完了処理](https://github.com/NousResearch/hermes-agent/blob/fc4f36c73b97825ed447efaf89a07ebb327d0638/agent/turn_truncation.py#L604)では、推論だけで本文が空になったとき、次回だけ推論を切り、[モデル上限を考慮して出力枠を増やす](https://github.com/NousResearch/hermes-agent/blob/fc4f36c73b97825ed447efaf89a07ebb327d0638/agent/turn_truncation.py#L389)経路がある。全モデル共通の無制限な再送ではない。Navi の自律返信は予約と同意があるため、同じ処理をそのまま使えない。

## 採用する設計案と検証順

1. **根拠の選択を観測する。** 本人向け会話で、履歴件数・経過時間・権限・安全検査・容量のどれで情報が外れたかを本文なしで計測する。端末、案件、提供先、共有同意、削除状態を検索前に絞る。別のモードから都合のよい記憶を拾わない。既存の日本語検索を基準にし、検索漏れを測ってから追加索引を判断する。
2. **過去の決定を原文に結び付ける。** 最新の質問と本人の設定、現行の決定・撤回、会話の直前のやり取りを優先する。古い候補は出典ID、版、対象、発言者、時刻、確定か提案かを持たせる。訂正と元の発言が別々に脱落しないよう一緒に扱う。根拠が消えた場合は断言せず確認する。AIの提案を本人の決定に昇格させない。
3. **長期会話を圧縮する。** まずローカルで重複や古い実行ログを除き、必要時だけ中間の会話を要約する。要約は出典付きの再生成可能な派生物に限定。元の情報が訂正・削除・共有解除されたら検索、要約、キャッシュ、生成中の回答を無効化する。人格の安定部分を再利用しても権限判定は固定しない。要約のための外部送信は別の同意・予算が必要。
4. **出力を先に確保する。** モデルごとの文脈窓、入力制限、最大出力、残予算を確認し、固定指示・今回の入力・出力予約・安全余白を差し引いてから履歴を選ぶ。予約の上限と実測課金を別集計する。質問自体を切らない。現行のバイト数による保守的な見積もりを、実トークンと混同しない。投稿用の文体・長さを推論上限から独立させる。
5. **未完了理由ごとに扱う。** 上限到達、本文なし、拒否、通信結果不明、内容検査による見送りを分ける。本人向けは追加費用の範囲が明確な生成専用の再試行を最大1回まで検討。Teams では現在の1投稿1予約を維持し、再試行分の予約と二重投稿防止を設計するまで再送しない。外部操作を自動再実行しない。

### 次の合格条件

- 同じ決定に対して直後、3往復後、31分後、翌日、再起動後を比較する。元の決定、訂正、取り消し、未確定の案を区別し、必要な根拠の取得率と誤答を分けて記録する。
- 同じ案件名の別端末、別案件、削除後、共有解除後は対象外の本文・要約が入力に入らないこと。取得後から生成完了までの変更も試す。
- [今回の実測](OPENAI-VALIDATION.md)に加え未使用の連続会話で、数値一致、根拠不足時の確認、口調、重複表現、出力上限での未完了、最終的に相手に届いた割合、費用、待ち時間を評価する。Teams 側は引用の用途別同意と失効通知が依存条件。
