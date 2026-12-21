import { check, number, str } from './domain.ts';
import { perspective } from './participation.ts';

const id = (s: unknown) => typeof s === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(s);
export async function teamMeeting(
  a: any,
  available: () => boolean,
  submitted: (agendaId: string) => boolean,
  call: (op: string, fields: Record<string, unknown>) => Promise<any>,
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
  const interested = submitted(agendaId) || !!suggestion;
  if (a.action === 'minutes') return { ...m, suggestion, interested };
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
