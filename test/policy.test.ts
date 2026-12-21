import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { Navi } from '../src/core.ts';
import { pace, idle, resting } from '../src/policy.ts';
import { pairActivity, receiveActivity } from '../src/activity.ts';
import { Mobile } from '../src/mobile.ts';
const p = 'ゲーム',
  other = '日誌';
function setup(t: TestContext) {
  let now = Date.parse('2026-05-01T02:00:00Z');
  const n = new Navi(':memory:', () => now);
  t.after(() => n.close());
  const step = (m: number) => {
    now += m * 60000;
    n.tick();
  };
  const event = (origin = 'spark', age = 0, project = p) =>
    Number(
      n.run(
        "INSERT INTO events(project,origin,body,status,due,sent) VALUES(?,?,'確認','read',?,?)",
        project,
        origin,
        now - age * 60000,
        now - age * 60000,
      ).lastInsertRowid,
    );
  const vote = (id: number, rating: string) => n.command(p, { op: 'timing', id, rating });
  function seed() {
    n.command(p, {
      op: 'memory',
      kind: '好み',
      name: '遊び方',
      value: '小さな相棒を育てるゲームが好き',
      version: 0,
    });
    receiveActivity(n, pairActivity(n, p), { prompts: ['散歩した分だけ相棒の見た目が変わったら面白そう'] });
  }
  return { n, event, step, vote, seed };
}
test('today beats project, project beats shared habit, base stays unchanged and day rolls over', async (t) => {
  const { n, step } = setup(t);
  await n.chat(p, '敬語で');
  await n.chat(p, '敬語で');
  n.command(p, { op: 'approve', id: n.row('SELECT id FROM proposals').id });
  await n.chat(p, 'この案件ではタメ口で');
  assert.equal(n.effective(p).tone, 'casual');
  assert.equal(n.effective(other).tone, 'polite');
  await n.chat(p, '今日は敬語がいい');
  assert.equal(n.effective(p).tone, 'polite');
  assert.equal(n.profile().tone, 'casual');
  step(1440);
  assert.equal(n.effective(p).tone, 'casual');
  assert.equal(n.traits(p).length, 1);
});
test('a contextual correction is applied locally before any API call', async (t) => {
  const { n } = setup(t);
  let calls = 0;
  n.provider = async () => {
    calls++;
    return 'unused';
  };
  await n.chat(p, '今日は短く答えて', true);
  assert.equal(calls, 0);
  assert.equal(n.effective(p).style, 'brief');
  assert.equal(n.view(p).memories.length, 0);
  await n.chat(p, '「今日は番号付きで」と言われた');
  assert.equal(n.effective(p).style, 'brief');
});
test('only explicit reactions count; ambiguity, projects, edits, reversal and age are respected', async (t) => {
  const { n, event, step, vote } = setup(t);
  const a = event();
  assert.equal(pace(n, p, 'spark').count, 0);
  await n.chat(p, 'さっきの提案は今じゃなくてよかった');
  vote(a, 'later');
  assert.equal(pace(n, p, 'spark').count, 1);
  const b = event();
  await n.chat(p, 'さっきの通知は助かった');
  assert.equal(pace(n, p, 'spark').count, 1);
  vote(b, 'later');
  assert.equal(pace(n, p, 'spark').mode, 'gentle');
  assert.equal(pace(n, other, 'spark').count, 0);
  assert.equal(pace(n, p, 'report').count, 0);
  assert.throws(() => vote(event('spark', 0, other), 'good'));
  vote(b, 'good');
  assert.equal(pace(n, p, 'spark').mode, 'normal');
  vote(b, 'undo');
  assert.equal(pace(n, p, 'spark').count, 1);
  step(31 * 1440);
  assert.equal(pace(n, p, 'spark').count, 0);
});
test('positive timing preserves cadence unless the owner actually asks for earlier contact', async (t) => {
  const { n, event, step, vote } = setup(t);
  const a = event(),
    b = event();
  vote(a, 'good');
  vote(b, 'good');
  await n.chat(p, 'ただいま');
  step(6);
  assert.equal(idle(n, p, 'spark', 15), '会話直後');
  vote(a, 'soon');
  vote(b, 'soon');
  assert.equal(idle(n, p, 'spark', 15), '');
  await n.chat(p, '今日は疲れた');
  await n.chat(p, 'ありがとう');
  step(20);
  assert.ok(resting(n, p));
  assert.equal(idle(n, p, 'spark', 15), '休息を優先');
  await n.chat(p, 'もう大丈夫');
  assert.ok(!resting(n, p));
});
test('learned quiet preparation leaves a usable idea without a push, unread badge or daily charge', async (t) => {
  const { n, event, step, vote, seed } = setup(t);
  vote(event('spark', 200), 'later');
  vote(event('spark', 300), 'later');
  const sent: string[] = [];
  const m = new Mobile(n, {
    host: 'fake.invalid',
    send: async (_, body) => {
      sent.push(body);
      return 200;
    },
  });
  for (const op of ['mobileCreate', 'mobileTest', 'mobileEnable']) await m.command(p, { op });
  sent.length = 0;
  seed();
  step(70);
  await m.pump();
  const view = n.view(p);
  assert.equal(view.sparks[0].prepared, true);
  assert.equal(view.events.length, 0);
  assert.equal(sent.length, 0);
  assert.equal(n.row("SELECT sent FROM events WHERE status='prepared'").sent, null);
  n.command(p, { op: 'sparkSave', id: view.sparks[0].id });
  assert.equal(n.view(p).sparks[0].state, 'saved');
});
test('repeated excessive initiative rests; reset enables preparation; pausing learning blocks new votes', (t) => {
  const { n, event, step, vote, seed } = setup(t);
  vote(event('spark', 120), 'less');
  vote(event('spark', 320), 'less');
  seed();
  step(40);
  assert.equal(n.view(p).sparks.length, 0);
  n.command(p, { op: 'resetTiming' });
  step(2);
  assert.equal(n.view(p).sparks.length, 1);
  n.command(p, { op: 'pauseLearning' });
  assert.throws(() => vote(event(), 'good'));
});
test('pending development consultation wins over older waiting notices; reservation wins over both', (t) => {
  const { n, step } = setup(t);
  for (const origin of ['wait-1', 'report-2', 'reminder'])
    n.run("INSERT INTO events(project,origin,body,due) VALUES(?,?,'確認',?)", p, origin, n.now());
  step(0);
  assert.equal(n.row("SELECT origin FROM events WHERE status='unread'").origin, 'reminder');
  step(1);
  assert.equal(n.row("SELECT origin FROM events WHERE status='pending'").origin, 'wait-1');
});
test('quiet request survives unrelated turns, reservations stay active and normal contact resumes', async (t) => {
  const { n, step } = setup(t);
  await n.chat(p, '今日は静かにして');
  await n.chat(p, 'ありがとう');
  n.run("INSERT INTO events(project,origin,body,due) VALUES(?,'report-1','相談',?)", p, n.now());
  await n.chat(p, '1分後に水を飲むをリマインド');
  step(2);
  assert.equal(n.row("SELECT origin FROM events WHERE status='unread'").origin, 'reminder');
  assert.equal(n.row("SELECT reason FROM events WHERE status='pending'").reason, '今日の声かけは休止中');
  await n.chat(p, '通知を再開');
  step(1);
  assert.equal(n.row("SELECT count(*) n FROM events WHERE status='pending'").n, 0);
});
test('idle days create no forced activity, calls or negative feedback', (t) => {
  const { n, step } = setup(t);
  for (let i = 0; i < 24 * 7; i++) step(60);
  assert.equal(n.rows('SELECT * FROM events').length, 0);
  assert.equal(n.view(p).decisions.recent.length, 0);
});
test('an inferred style cannot override an approved one and a clear request can', async (t) => {
  const { n } = setup(t);
  await n.chat(p, '番号付きで');
  await n.chat(p, '番号付きで');
  n.command(p, { op: 'approve', id: n.row('SELECT id FROM proposals').id });
  await n.chat(p, '短めの回答だと助かる');
  await n.chat(p, '短めの回答だと助かる');
  assert.equal(n.effective(p).style, 'steps');
  await n.chat(p, 'この案件では短く答えて');
  assert.equal(n.effective(p).style, 'brief');
});
