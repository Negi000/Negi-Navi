import { createHash } from 'node:crypto';
import { safeExcerpt } from './ideas.ts';
import { check, number, str } from './domain.ts';
import { perspective } from './participation.ts';

const id = (s: unknown) => typeof s === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(s);
type Submission = {
  revision: number;
  currentRevision: number | null;
  sourceChanged: number | null;
  checkedAt: number | null;
  stamp: string | null;
};

export async function teamMeeting(
  a: any,
  available: () => boolean,
  submitted: (agendaId: string) => Submission | undefined,
  call: (op: string, fields: Record<string, unknown>) => Promise<any>,
  relay?: string,
) {
  check(available(), '離席中は会議を開けません。');
  if (a.action === 'list') {
    const { meetings } = await call(
      'meetingList',
      a.before === undefined ? {} : { before: number(a.before) },
    );
    check(Array.isArray(meetings) && meetings.length <= 20);
    return meetings.map((m) => {
      check(id(m.agendaId));
      return {
        agendaId: m.agendaId,
        goal: str(m.goal, 600),
        answer: m.answer,
        reason: m.reason,
        cursor: number(m.cursor),
      };
    });
  }
  const agendaId = str(a.agendaId, 64);
  check(id(agendaId));
  const { meeting: m } = await call('meetingMinutes', { agendaId });
  check(m?.agendaId === agendaId && Array.isArray(m.entries) && Array.isArray(m.guests));
  const suggestion = perspective(str(m.goal, 600));
  const local = submitted(agendaId);
  const interested = !!local || !!suggestion;
  // Compare the reviewed Teams proposal to the current local approval after the
  // network read. Neither the local stamp nor the private draft goes to Teams.
  const draftState = !local ? undefined : !local.stamp ? 'missing'
    : local.sourceChanged ? 'changed' : local.currentRevision !== local.revision ? 'edited'
    : local.checkedAt === null ? 'unchecked' : 'reviewed';
  const reviewKey = local ? createHash('sha256').update(JSON.stringify([
    agendaId, m.revision, m.goal, m.later, m.success, m.question?.questionId, m.note,
    local.revision, local.stamp, draftState,
  ])).digest('hex') : undefined;
  const canAnswer =
    !!relay && m.reason === 'owner_required' && id(m.question?.questionId) && m.question.relay === relay;
  if (a.action === 'minutes') return { ...m, suggestion, interested, canAnswer,
    draftState, reviewKey, submittedRevision: local?.revision };
  if (a.action === 'owner') {
    check(
      canAnswer && a.questionId === m.question.questionId && a.revision === m.revision && a.note === m.note,
      '保留内容が変わりました。議事録を確認してください。',
    );
    check(a.reviewKey === reviewKey && (!local || m.revision === local.revision),
      '提出内容または手元の確認状態が変わりました。議事録を更新してから回答してください。');
    check(a.confirm === true && available() && id(a.requestId) && ['accept', 'reject'].includes(a.choice));
    const comment = a.comment === '' || a.comment === undefined ? undefined : str(a.comment, 600);
    check(
      !comment || (safeExcerpt(comment) && !/[\p{Cf}\p{Cc}]/u.test(comment)),
      '個人情報や秘密、改行を除いてください。',
    );
    const reply = await call('meetingOwnerReply', {
      agendaId,
      requestId: a.requestId,
      questionId: a.questionId,
      choice: a.choice,
      comment,
    });
    check(
      reply.agendaId === agendaId &&
        reply.questionId === a.questionId &&
        reply.reason === (a.choice === 'accept' ? 'decision' : 'owner_rejected'),
      '回答を照合できません。議事録を再確認してください。',
    );
    return reply.reason;
  }
  check(
    a.confirm === true && id(a.requestId) && available() && !m.reason,
    '会議の状態と参加設定を確認してください。',
  );
  const fields = { agendaId, requestId: a.requestId };
  if (a.action === 'decide' || a.action === 'decline') {
    check(m.answer === 'invited');
    const answer = a.action === 'decide' && interested ? 'joined' : 'declined';
    await call('meetingReply', { ...fields, answer });
    return answer;
  }
  check(a.action === 'speak' && m.answer === 'joined' && suggestion && a.text === suggestion);
  await call('meetingSpeak', { ...fields, text: suggestion, kind: 'opinion' });
  return 'sent';
}
