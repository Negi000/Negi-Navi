import { test } from 'node:test';
import assert from 'node:assert/strict';
import { teamMeeting } from '../src/team-meeting.ts';

const local = { revision: 1, currentRevision: 1, sourceChanged: 0, checkedAt: 10, stamp: 'private' };
const input = { agendaId: 'test', action: 'decide', requestId: 'one', confirm: true };
test('Navi declines unrelated invitations and joins a submitted topic without disclosing personal context', async () => {
  for (const submitted of [true, false]) {
    const calls: object[] = [];
    const answer = await teamMeeting(input, () => true, () => submitted ? local : undefined, async (op, fields) => {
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
    await assert.rejects(teamMeeting({ ...input, confirm }, () => active, () => local, async (op) => {
      calls.push(op);
      if (confirm) active = false;
      return { meeting: { agendaId: 'test', answer: 'invited', entries: [], guests: [], goal: '散歩' } };
    }));
    assert.deepEqual(calls, ['meetingMinutes']);
  }
});

test('owner reviews the current submission and local status without exporting either review metadata or edits', async () => {
  let draft = { ...local };
  const meeting = {
    agendaId: 'color', revision: 1, goal: '背景色', later: '位置情報', success: '読める',
    entries: [], guests: [], reason: 'owner_required', note: '青で試す',
    question: { questionId: 'q', relay: 'navi' },
  };
  const sent: object[] = [];
  const run = (action: string, fields = {}) => teamMeeting(
    { action, agendaId: 'color', ...fields }, () => true, () => draft, async (op, data) => {
      if (op === 'meetingMinutes') return { meeting };
      sent.push({op, ...data});
      return {agendaId:'color', questionId:'q', reason:'owner_rejected'};
    }, 'navi',
  );
  const initial = await run('minutes');
  assert.equal(initial.draftState, 'reviewed');
  const reply = {questionId:'q', revision:1, note:meeting.note, requestId:'one', confirm:true, choice:'reject'};
  await assert.rejects(run('owner', reply));
  draft = {...draft, stamp:'local-change', sourceChanged:1};
  await assert.rejects(run('owner', {...reply,reviewKey:initial.reviewKey}));
  const updated = await run('minutes');
  assert.equal(updated.draftState, 'changed');
  assert.ok(!JSON.stringify(updated).includes('local-change'));
  meeting.success = '字幕を読める';
  await assert.rejects(run('owner', {...reply,reviewKey:updated.reviewKey}));
  meeting.revision = 2;
  await assert.rejects(run('owner', {...reply,revision:2,reviewKey:(await run('minutes')).reviewKey}));
  assert.deepEqual(sent, []);
  meeting.revision = 1;
  await run('owner', {...reply,reviewKey:(await run('minutes')).reviewKey});
  assert.deepEqual(sent, [{op:'meetingOwnerReply',agendaId:'color',questionId:'q',requestId:'one',
    choice:'reject',comment:undefined}]);
});
