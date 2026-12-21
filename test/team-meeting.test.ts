import { test } from 'node:test';
import assert from 'node:assert/strict';
import { teamMeeting } from '../src/team-meeting.ts';

const input = { agendaId: 'test', action: 'decide', requestId: 'one', confirm: true };
test('Navi declines unrelated invitations and joins a submitted topic without disclosing personal context', async () => {
  for (const submitted of [true, false]) {
    const calls: object[] = [];
    const answer = await teamMeeting(input, () => true, () => submitted, async (op, fields) => {
      calls.push({ op, ...fields });
      return { meeting: { agendaId: 'test', answer: 'invited', entries: [], guests: [], goal: '新しい題材' } };
    });
    assert.equal(answer, submitted ? 'joined' : 'declined');
    assert.deepEqual(calls, [
      { op: 'meetingMinutes', agendaId: 'test' },
      { op: 'meetingReply', agendaId: 'test', requestId: 'one', answer },
    ]);
  }
});

test('no meeting response without consent or when focus begins during the minutes lookup', async () => {
  for (const confirm of [true, false]) {
    let active = true;
    const calls: string[] = [];
    await assert.rejects(teamMeeting({ ...input, confirm }, () => active, () => true, async (op) => {
      calls.push(op);
      if (confirm) active = false;
      return { meeting: { agendaId: 'test', answer: 'invited', entries: [], guests: [], goal: '散歩' } };
    }));
    assert.deepEqual(calls, ['meetingMinutes']);
  }
});
