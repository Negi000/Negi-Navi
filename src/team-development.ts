import { taskObservation } from './work-continuity.ts';
import { randomUUID } from 'node:crypto';
import type { Navi } from './core.ts';
import { check, number } from './domain.ts';
import { shareCommand } from './sharing.ts';

export const developmentSchema = `
CREATE TABLE IF NOT EXISTS t35Observations(submissionId TEXT PRIMARY KEY, observationVersion INTEGER NOT NULL, observedAt INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS t3Progress(submissionId TEXT PRIMARY KEY, progress TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS t3Submissions(
 binding TEXT, draft INTEGER, plan INTEGER, revision INTEGER, submissionId TEXT UNIQUE,
 taskId TEXT, state TEXT NOT NULL, expiresAt INTEGER, phase TEXT, cancelId TEXT,
 PRIMARY KEY(binding,draft,revision)
);`;

export async function development(
  n: Navi,
  project: string,
  remote: string,
  binding: string,
  a: any,
  call: (op: string, fields: Record<string, unknown>) => Promise<any>,
) {
  const submit = a.action === 'submit',
    cancel = a.action === 'cancel';
  check(submit || cancel || a.action === 'status');
  let submissionId = a.submissionId;
  let fields: Record<string, unknown>;
  if (submit) {
    const plan = number(a.plan);
    const draft = shareCommand(n, project, { action: 'open', plan }) as any;
    check(
      a.confirm === true &&
        draft &&
        draft.checkedAt != null &&
        !draft.sourceChanged &&
        draft.revision === a.revision &&
        draft.stamp === a.stamp,
      '確認済みの版を開き直してください。',
    );
    const { kind, remote: target, goal, later, success } = draft.content;
    check(
      kind === 'request' && target === remote && a.remote === remote,
      '正式依頼の用途と提出先を確認してください。',
    );
    const old = n.row(
      'SELECT * FROM t3Submissions WHERE binding=? AND draft=? AND revision=?',
      binding,
      draft.id,
      draft.revision,
    );
    check(!old || old.state === 'unknown', '正式依頼の履歴を確認してください。');
    submissionId = old?.submissionId ?? randomUUID();
    check(
      !n.row(
        `SELECT 1 FROM t3Submissions WHERE binding=? AND plan=? AND submissionId<>?
      AND state IN ('unknown','pending','cancelling','planning')`,
        binding,
        plan,
        submissionId,
      ),
      '同じ試作案に未確認または進行中の依頼があります。先に履歴を照会してください。',
    );
    if (!old)
      n.run(
        `INSERT INTO t3Submissions(binding,draft,plan,revision,submissionId,state)
      VALUES(?,?,?,?,?,'unknown')`,
        binding,
        draft.id,
        plan,
        draft.revision,
        submissionId,
      );
    fields = {
      requestId: submissionId,
      revision: draft.revision,
      goal,
      later,
      success,
      confirm: true,
      operation: 'plan',
      executionBudgetMicros: 0,
    };
  } else {
    check(typeof submissionId === 'string');
    fields = { submissionId };
  }
  const row = n.row('SELECT * FROM t3Submissions WHERE binding=? AND submissionId=?', binding, submissionId);
  check(row);
  if (cancel) {
    check(a.confirm === true && ['pending', 'cancelling'].includes(row.state));
    fields.requestId = row.cancelId ?? randomUUID();
    n.run(
      "UPDATE t3Submissions SET state='cancelling',cancelId=? WHERE submissionId=?",
      String(fields.requestId),
      submissionId,
    );
  }
  const r = await call(
    submit ? 'submitDevelopment' : cancel ? 'cancelDevelopment' : 'developmentStatus',
    fields,
  );
  const phases =
    r.state === 'closed'
      ? ['completed', 'failed', 'interrupted', 'not-sent']
      : r.state === 'planning'
        ? [null, 'received', 'starting', 'running', 'needs-reconciliation']
        : [null];
  check(r.progress === undefined || (a.action === 'status' && r.phase === 'completed' &&
    ['pausing','running','resumable','waiting','stopping','interrupted','failed','awaiting-verification',
      'verifying','review','accepted','verification-failed','check'].includes(r.progress)),
    'Teams の実行記録を確認できません。');
  check(
    r.submissionId === submissionId &&
      r.revision === row.revision &&
      typeof r.taskId === 'string' &&
      /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(r.taskId) &&
      (!row.taskId || row.taskId === r.taskId) &&
      Number.isSafeInteger(r.expiresAt) &&
      r.expiresAt > 0 &&
      (!row.expiresAt || row.expiresAt === r.expiresAt) &&
      phases.includes(r.phase) &&
      ['pending', 'expired', 'cancelled', 'planning', 'closed'].includes(r.state) &&
      (!cancel || r.state !== 'pending') &&
      (row.state !== 'planning' || ['planning', 'closed'].includes(r.state)) &&
      (!['cancelled', 'expired', 'closed'].includes(row.state) ||
        (row.state === r.state && row.phase === r.phase)),
    '依頼の応答を照合できません。履歴から再照会してください。',
  );
  n.tx(()=>{
    if(a.action==='status'){
      const previous=n.row('SELECT observationVersion FROM t35Observations WHERE submissionId=?',submissionId);
      let observation;
      try {observation=taskObservation(r.continuity,r.taskId,row.revision,previous?.observationVersion??0);}
      catch {check(false,'進捗の版を確認できません。再照会してください。');}
      if(observation)n.run('INSERT OR REPLACE INTO t35Observations VALUES(?,?,?)',
        submissionId,observation.version,observation.observedAt);
      check(r.handoff===undefined || (observation && r.progress==='check' &&
        ['awaiting-receipt','transferred'].includes(r.handoff)), '引き継ぎを確認できません。');
      check(r.transferStage===undefined || (r.handoff===undefined && observation && r.progress==='check' &&
        ['redirected','reconciling','pending-review'].includes(r.transferStage)), '移行先の進捗を確認できません。');
      if(r.progress)n.run('INSERT OR REPLACE INTO t3Progress VALUES(?,?)',submissionId,r.transferStage??r.handoff??r.progress);
      else n.run('DELETE FROM t3Progress WHERE submissionId=?',submissionId);
    }
    n.run(
      'UPDATE t3Submissions SET taskId=?,state=?,expiresAt=?,phase=? WHERE submissionId=?',
      r.taskId,r.state,r.expiresAt,r.phase,submissionId,
    );
  });
  if (a.action === 'status' && r.phase === 'completed')
    return r.progress?'Teams での実行状況を更新しました。':'計画作成が完了しました。実行状況は未確認です。';
  if (r.state === 'pending') return 'Teams が正式依頼を受け付けました。実行は未承認です。';
  if (r.state === 'cancelled') return '正式依頼を取り消しました。';
  if (r.state === 'expired') return '受付期限が切れました。';
  return '計画担当への引き渡し後です。実行には別途承認が必要です。';
}
