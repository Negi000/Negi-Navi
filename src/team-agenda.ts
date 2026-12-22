import { randomUUID } from 'node:crypto';
import type { Navi } from './core.ts';
import { check, number, InputError } from './domain.ts';
import { shareCommand } from './sharing.ts';

export const agendaSchema = `
CREATE TABLE IF NOT EXISTS t2Submissions(
 binding TEXT, draft INTEGER, plan INTEGER, revision INTEGER, submissionId TEXT UNIQUE,
 agendaId TEXT, state TEXT NOT NULL, reason TEXT, cancelId TEXT,
 PRIMARY KEY(binding,draft,revision)
);`;

export async function agenda(
  n: Navi,
  project: string,
  remote: string,
  binding: string,
  a: any,
  call: (op: string, fields: Record<string, unknown>) => Promise<any>,
) {
  const submit = a.action === 'submit';
  const cancel = a.action === 'cancel';
  check(submit || cancel || a.action === 'status');
  let submissionId = a.submissionId;
  let fields: Record<string, unknown>;
  if (submit) {
    const plan = number(a.plan);
    const draft = shareCommand(n, project, { action: 'open', plan }) as any;
    check(
      a.confirm === true &&
        draft &&
        draft.checkedAt !== null &&
        draft.revision === a.revision &&
        draft.stamp === a.stamp,
      '確認済みの版を開き直してください。',
    );
    const { kind, remote: target, goal, later, success } = draft.content;
    check(kind === 'agenda' && target === remote && a.remote === remote, '提出先と用途を確認してください。');
    const old = n.row(
      'SELECT * FROM t2Submissions WHERE binding=? AND draft=? AND revision=?',
      binding,
      draft.id,
      draft.revision,
    );
    check(!old || (old.state === 'unknown' && !old.cancelId), '提出履歴から照会してください。');
    submissionId = old?.submissionId ?? randomUUID();
    if (!old)
      n.run(
        "INSERT INTO t2Submissions(binding,draft,plan,revision,submissionId,state) VALUES(?,?,?,?,?,'unknown')",
        binding,
        draft.id,
        plan,
        draft.revision,
        submissionId,
      );
    fields = { requestId: submissionId, revision: draft.revision, goal, later, success };
  } else {
    check(typeof submissionId === 'string');
    fields = { submissionId };
  }
  const row = n.row('SELECT * FROM t2Submissions WHERE binding=? AND submissionId=?', binding, submissionId);
  check(row);
  const recovering = a.expectedAgendaId !== undefined;
  if (recovering)
    check(a.action === 'status' && row.state === 'unknown' && !row.agendaId &&
      row.revision === a.revision && typeof a.expectedAgendaId === 'string',
      '提出履歴が変わりました。議事録を更新してください。');
  if (cancel) {
    check(a.confirm === true && (row.state === 'pending' || row.state === 'cancelling'));
    fields.requestId = row.cancelId ?? randomUUID();
    n.run(
      "UPDATE t2Submissions SET state='cancelling',cancelId=? WHERE submissionId=?",
      String(fields.requestId),
      submissionId,
    );
  }
  const r = await call(submit ? 'submitAgenda' : cancel ? 'cancelAgenda' : 'agendaStatus', fields);
  const reasons = new Map([
    ['pending', 'accepted'],
    ['cancelled', 'withdrawn'],
    ['started', 'meeting_started'],
  ]);
  if (
    r.submissionId !== submissionId ||
    (recovering && (r.agendaId !== a.expectedAgendaId || r.state !== 'started')) ||
    r.revision !== row.revision ||
    typeof r.agendaId !== 'string' ||
    !/^[a-zA-Z0-9_.-]{1,64}$/.test(r.agendaId) ||
    (row.agendaId && r.agendaId !== row.agendaId) ||
    !reasons.has(r.state) ||
    reasons.get(r.state) !== r.reason ||
    (cancel && r.state === 'pending') ||
    (submit && r.state !== 'pending') ||
    (['started', 'cancelled'].includes(row.state) && row.state !== r.state)
  )
    throw new InputError('議題の応答を照合できません。履歴から再照会してください。');
  n.run(
    'UPDATE t2Submissions SET agendaId=?,state=?,reason=? WHERE submissionId=?',
    r.agendaId,
    r.state,
    r.reason,
    submissionId,
  );
  return r.state === 'started'
    ? '会議開始済みのため取消できません。'
    : r.state === 'cancelled'
      ? '提出を取り消しました。'
      : 'Teams が議題を受け付けました。';
}
