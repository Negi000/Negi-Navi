import test from 'node:test';
import assert from 'node:assert/strict';
import { Navi } from '../src/core.ts';
import { Phone } from '../src/phone.ts';
import { wishes, wishNotice, wishReply } from '../src/wishes.ts';
import { replayWishes } from '../src/wishes-demo.ts';
const p = 'ホーム',
  day = 86400000;
function setup(t: test.TestContext) {
  let now = Date.parse('2026-05-01T10:00+09:00');
  const n = new Navi(':memory:', () => now);
  t.after(() => n.close());
  const wait = (ms = day) => (now += ms);
  const say = async (s: string) => {
    await n.chat(p, s);
  };
  async function arc() {
    await say('同期処理が動かない');
    wait();
    await say('同期処理を試した');
    wait();
    await say('同期処理が直った');
  }
  const current = () => wishes(n, p)[0];
  const ref = () => ({ id: current().id, key: current().key });
  const change = (state: string) => n.command(p, { op: 'setWish', ...ref(), state });
  const sent: string[] = [];
  const phone = new Phone(n, p, 'https://navi.example', 'master', async (_, opts) => {
    sent.push(String(opts?.body));
    return Response.json({ ok: true, id: 'master', spawned: false });
  });
  const token = phone.redeem(phone.pair().url.split('=')[1]);
  const run = (op: string, a: any = {}) => phone.run(token, { op, ...a });
  return { n, wait, say, arc, current, ref, change, sent, run };
}
test('120 days with two restarts: wait for new evidence, one offer, no autonomous API or request', async () => {
  const r = await replayWishes();
  assert.deepEqual([r.calls, r.offers, r.requests], [0, 1, 0]);
  assert.deepEqual(
    r.log.filter((x) => x.notice).map((x) => x.day),
    [100],
  );
  assert.match(r.log[3].answer!, /散歩/);
  assert.equal(r.log[2].goal, r.log.at(-1)?.goal);
  assert.equal(r.log.find((x) => x.day === 104)?.blocked, true);
  assert.match(r.log.find((x) => x.day === 112)!.step!, /条件だけ/);
});
test('same day, repeated reports, inactive learning, removal and project boundaries', async (t) => {
  const { n, wait, say, current, change } = setup(t);
  for (const text of ['同期処理が動かない', '同期処理を試した', '同期処理が直った']) await say(text);
  wait();
  await say('同期処理が直った');
  wait();
  await say('同期処理が直った');
  assert.equal(current(), undefined);
  wait();
  await say('同期処理を検証した');
  wait();
  await say('無事に同期処理が直った！');
  assert.ok(current());
  assert.deepEqual(wishes(n, '別'), []);
  assert.equal(wishReply(n, p, '長期目標は？'), undefined);
  change('together');
  n.command(p, { op: 'pauseLearning' });
  assert.equal(current(), undefined);
  n.command(p, { op: 'resumeLearning' });
  assert.equal(current().state, 'together');
  const entry = n.diary(p).find((x) => x.turn === current().id)!;
  n.command(p, { op: 'removeEntry', id: entry.turn, version: entry.version });
  assert.equal(n.rows('SELECT * FROM wishes').length, 0);
  n.command(p, { op: 'clear' });
  assert.equal(current(), undefined);
});
test('focus delays a proposal, then interruption and a later clue cannot repeat it', async (t) => {
  const { n, arc, wait, say, current } = setup(t);
  await arc();
  wait();
  await say('同期処理を検証した');
  n.command(p, { op: 'focus', minutes: 90 });
  wait(3600000);
  n.tick();
  assert.ok(!current().event);
  wait(3600000);
  n.tick();
  assert.ok(!current().event);
  wait(day);
  n.tick();
  const id = current().event;
  assert.ok(id);
  assert.ok(wishNotice(n, p, id));
  assert.equal(n.view(p).events.filter((e) => e.id === id).length, 1);
  await say('また同期処理が動かない');
  assert.ok(!current().event);
  assert.ok(!wishNotice(n, p, id));
  wait(5 * day);
  await say('同期処理の原因が分かった');
  wait(3600000);
  n.tick();
  assert.ok(!current().event);
});
test('pause, decline, stale choices, explicit resumption and completion', async (t) => {
  const { n, arc, wait, say, current, change, ref } = setup(t);
  await arc();
  const old = ref();
  change('pause');
  assert.throws(() => n.command(p, { op: 'setWish', ...old, state: 'together' }));
  wait();
  await say('同期処理を検証した');
  wait(3600000);
  n.tick();
  assert.ok(!current().event);
  change('retire');
  assert.doesNotMatch(wishReply(n, p, 'ナギの夢は？')!, /再開/);
  assert.throws(() => change('together'));
  change('wish');
  change('together');
  change('done');
  assert.equal(current().ready, false);
});
test('Teams gets only the reviewed draft once, no source quotes, task is linked', async (t) => {
  const { arc, ref, run, sent, current } = setup(t);
  await arc();
  await assert.rejects(run('wishDraft', ref()));
  await run('setWish', { ...ref(), state: 'together' });
  const wish = ref();
  const { body } = await run('wishDraft', wish);
  assert.ok(body);
  assert.match(body, /確認条件/);
  assert.match(body, /Muse.*Dots/);
  assert.doesNotMatch(body, /同期処理/);
  const { key } = await run('preview', { body, wish });
  assert.equal(sent.length, 0);
  await run('send', { key });
  assert.equal(sent.length, 1);
  assert.equal(JSON.parse(sent[0]).message, body);
  assert.ok(current().task);
  assert.match(current().taskLabel, /受付済み/);
  await assert.rejects(run('send', { key }));
  await assert.rejects(run('wishDraft', ref()));
  assert.equal(sent.length, 1);
});
test('new evidence invalidates a reviewed draft and rolls back the queue', async (t) => {
  const { n, arc, say, ref, change, run, sent } = setup(t);
  await arc();
  change('together');
  const wish = ref();
  const { body } = await run('wishDraft', wish);
  const { key } = await run('preview', { body, wish });
  await say('また同期処理が動かない');
  await assert.rejects(run('send', { key }));
  await assert.rejects(run('wishDraft', ref()));
  assert.deepEqual(n.taskList(p), []);
  assert.equal(sent.length, 0);
});
test('a second completed arc informs the trial until that precedent is put aside', async (t) => {
  const { n, wait, arc, say } = setup(t);
  await arc();
  const subject = () => wishes(n, p).find((x) => x.topic === '歩数表示')!;
  for (const line of ['歩数表示が動かない', '歩数表示を試した', '歩数表示が直った']) {
    wait();
    await say(line);
  }
  const initial = subject();
  assert.match(initial.step, /端末B/);
  assert.match(initial.why, /同期処理/);
  assert.equal(initial.ready, false);
  const older = wishes(n, p).find((x) => x.topic === '同期処理')!;
  n.command(p, { op: 'setWish', id: older.id, key: older.key, state: 'pause' });
  assert.doesNotMatch(subject().why, /同期処理/);
  assert.notEqual(subject().key, initial.key);
  assert.equal(subject().goal, initial.goal);
  assert.doesNotMatch(subject().step, /端末B/);
  assert.throws(() => n.command(p, { op: 'setWish', id: initial.id, key: initial.key, state: 'together' }));
});
test('a retired user commitment overrides an overlapping aspiration; reminders win first', async (t) => {
  const { n, wait, say, arc, current } = setup(t);
  await arc();
  wait();
  await say('同期処理を検証した');
  n.command(p, { op: 'remind', minutes: 1, body: '休憩' });
  wait(3600000);
  n.tick();
  assert.equal(n.view(p).events.find((e) => e.origin === 'reminder')?.status, 'unread');
  assert.ok(!current().event);
  n.command(p, { op: 'memory', kind: '目標', name: '同期処理', value: '同期処理を完成させる', version: 0 });
  const g = n.view(p).commitments[0];
  n.command(p, { op: 'goalState', id: g.id, version: g.version, state: 'retired' });
  assert.equal(current(), undefined);
});

test('original day 100 repeat before delivery makes the wish stale, later evidence yields one proposal', async () => {
  const r = await replayWishes(100);
  assert.deepEqual([r.calls, r.offers, r.lateProposals, r.requests], [0, 0, 1, 0]);
});
