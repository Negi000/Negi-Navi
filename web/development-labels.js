export const developmentLabels = {unknown:'受付未確認',pending:'担当選択待ち',cancelling:'取消未確認',cancelled:'取消済み',expired:'期限切れ',planning:'計画担当へ引き渡し中',closed:'計画受付終了'};
export const executionLabels = {'awaiting-receipt':'引き継ぎ先の受領待ち（元の端末での再開は停止中）',
  transferred:'引き継ぎ済み（次の工程は開始前）',redirected:'再指名済み（再転送待ち）',
  reconciling:'移行先の工程を照合中（再実行保留）','pending-review':'移行先の工程終了（検証・受入待ち）',waiting:'開始待ち',running:'隔離実行中',pausing:'一時停止を予約済み',resumable:'未実行の工程から再開可能',
  stopping:'停止を確認中',interrupted:'中断・再計画が必要',failed:'実行失敗','awaiting-verification':'固定検証待ち',
  verifying:'検証中',review:'確認待ち',accepted:'レビュー受入済み','verification-failed':'検証不合格',check:'Teams で要確認'};
export const planningLabels = {received:'受付済み',starting:'準備中',running:'計画作成中',completed:'計画作成完了',failed:'失敗',interrupted:'中断','not-sent':'未送信','needs-reconciliation':'要照合'};
