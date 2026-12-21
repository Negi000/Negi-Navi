# v0.28　開発依頼から返答まで

[確認したNegi-Teamsのmain](https://github.com/Negi000/Negi-Teams/tree/c48d0046d487a082acf44afc02352838cc48e60c) は ebi-team 0.1.0。手元の旧コピーと今回取得した版の src/server は一致した。Teams側の改造やTask3パッチは不要。

## 自分の環境で使う

1. [スマホ初期設定](PHONE.md)を済ませ、同じマシンのTeamsでチャット形式のmasterを1つ起動する。既定のterminalでは返答を追跡できない。設定例は[進捗追跡](PROGRESS.md)を参照。
2. Naviの起動環境に次を設定する。ログはTeamsが実際に使うファイルの絶対パスに合わせる。ポートはTeamsの EBI_PORT と同じ値にする。既定の8787なら省略可。管理画面とTeamsのポートは外部に公開しない。

   ```ini
   NAVI_TEAMS_MASTER=master
   NAVI_TEAMS_PORT=8787
   NAVI_TEAMS_CHAT_LOG=/home/pi/Negi-Teams/.ebi-team/master-chat.jsonl
   ```

3. Naviを再起動し、スマホの通常モードで依頼の下書きを作成する。送信先、共有する本文、進捗ログの状態を確認して「この内容で依頼する」。ログ待ちは初回書き込み前にも出る。追跡オフや読取エラーの場合は送信前に設定を確認する。実際の担当に送ると開発や課金が始まり得る。
4. 「Teamsの進捗と相談」を開く。Naviは約5秒ごとにログを確認し、前面のスマホ画面は約20秒ごとに依頼欄を更新する。相談には「この相談に回答」から同じ依頼へ返信する。入力ダイアログや操作中は更新を待つ。閉じた画面への通知には別途ntfyが必要。

## 信頼できる範囲

送信はループバックの POST /control/send に限定。確認済みの依頼だけを送る。spawnIfMissing は false。src/server/index.ts の sendMessage が返す成功は受付を示す。src/server/control.ts は担当プロセスの入力確認を返さない。subscribe・ack・pending は配下のメッセージ配送用で、開発の回答を表さない。

- チャット以外の経路なら追跡不可を明示。受付応答を失った場合は自動再送しない。新規依頼の受信ログが一致すれば報告待ちに進む。未確認のままなら同じ依頼を作り直す前にTeamsで調べる。
- 案件・宛先・ログパス・ポートに加え、送信者、本文のハッシュ、依頼識別子を照合する。既定ポートで従来の追跡情報を引き継ぐ。途中で接続先を切り替えた場合は元の設定に戻して確認する。
- 報告はチャットの確定テキストのうち[指定形式](PROGRESS.md)の行のみ。通常の文章だけの返答は取り込めない。識別子は署名ではないため、信頼できるローカルのログを使う。完了は担当の申告で、[TeamsのT4](integrations/negi-teams/ROADMAP.md)が独立検証を管理し、Navi v0.31は本人向けにその結果と根拠を表示する。

## 再現試験

Linux、Node.js 24.22.3。信頼するTeamsの独立したチェックアウトで依存を導入し、サーバーをビルドしておく。Naviのルートで次を実行する。

```sh
npm run test:teams -- ../Negi-Teams-main
npm run test:teams -- ../Negi-Teams-main --lose-response
```

[試験コード](scripts/teams-roundtrip.ts)は一時DBでスマホ用HTTPサーバーを起動し、ペアリング、確認、送信、質問、再起動、回答、完了報告を通す。Teamsはビルドしたサーバー本体を別プロセスで起動し、専用の一時ディレクトリとテスト用CLIを使用する。CLIは固定の質問を返し、回答後に2,999歩と3,000歩の色判定を実行する。外部モデルによるコード生成、Android実機、Pi同居運用は対象外。

2回目はTeamsが受理した後に最初のHTTP応答だけをNaviの通信処理で破棄する。いずれも送信は依頼1件と回答1件。確認キーの再利用を拒否し、再起動後のログ再読込でも報告は2件のまま。[結果](validation/v0.28.json)
