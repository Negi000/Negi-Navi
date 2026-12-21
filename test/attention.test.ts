import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { Navi } from '../src/core.ts';
import { Phone } from '../src/phone.ts';
import { choose, type Option } from '../src/attention.ts';
import { pairActivity, receiveActivity } from '../src/activity.ts';
import { sparkView } from '../src/sparks.ts';

const p = '散歩',
  q = '別案件',
  day = 1440;
function fixture(t: TestContext) {
  let now = Date.parse('2027-01-01T10:00:00+09:00');
  const n = new Navi(':memory:', () => now);
  t.after(() => n.close());
  const advance = (min: number) => (now += min * 60000);
  const step = (min: number) => {
    advance(min);
    n.tick();
  };
  function seed(project: string, i = 0) {
    if (!i)
      n.command(project, {
        op: 'memory',
        kind: '好み',
        name: '遊び方',
        value: '小さな相棒を育てるゲームが好き',
        version: 0,
      });
    receiveActivity(n, pairActivity(n, project), {
      prompts: ['散歩した分だけ相棒の見た目が変わったら面白そう 試作' + i],
    });
  }
  return { n, advance, step, seed };
}
test('all 720 input orders preserve reservations and allow a private draft, never a second unsolicited interruption', () => {
  const kinds: Option['kind'][] = ['development', 'retry', 'progress', 'idea', 'routine', 'reservation'];
  const options: Option[] = kinds.map((kind) => ({
    kind,
    action: kind === 'idea' ? 'prepare' : 'speak',
    score: 1,
    commit: () => assert.fail('planning must not write'),
  }));
  let checks = 0;
  function permute(prefix: Option[], rest: Option[]) {
    if (rest.length) {
      for (const item of rest)
        permute(
          [...prefix, item],
          rest.filter((x) => x !== item),
        );
      return;
    }
    const result = (items: Option[]) => choose(items).map((o) => o.kind);
    assert.deepEqual(result(prefix), ['reservation', 'idea']);
    assert.deepEqual(result(prefix.filter((x) => x.kind !== 'reservation')), ['development', 'idea']);
    assert.deepEqual(result(prefix.filter((x) => !['reservation', 'development'].includes(x.kind))), [
      'retry',
    ]);
    checks++;
  }
  permute([], options);
  assert.equal(checks, 720);
  assert.deepEqual(choose([]), []);
});
test('a year of listening and planning with real chats: newly learned listening only defers the first pitch', async (t) => {
  const { n, step, advance, seed } = fixture(t);
  for (let i = 0; i < 12; i++) {
    const base = n.now();
    const style = i % 2 ? 'plan' : 'listen';
    for (let j = 0; j < 3; j++) {
      const { id } = await n.chat(p, '保存機能で詰まった');
      n.command(p, { op: 'support', id, style });
      advance(day);
    }
    assert.equal(n.relationship(p).style, style);
    seed(p, i);
    await n.chat(p, '散歩の歩数表示を実装した');
    step(31);
    const s = sparkView(n, p).find((x) => x.state === 'open')!;
    assert.equal(s.prepared, style === 'listen', 'month ' + i);
    if (s.prepared) {
      assert.equal(n.view(p).decisions.attention.mode, 'ready');
      step(61);
      assert.equal(sparkView(n, p)[0].prepared, true);
      await n.chat(p, '散歩の歩数表示を改善した');
      step(31);
      assert.equal(sparkView(n, p)[0].prepared, false);
    }
    n.command(p, { op: 'sparkSave', id: s.id });
    advance(31 * day - (n.now() - base) / 60000);
  }
});
test('requested retry survives reservation and wins against a newly supported draft in another project', async (t) => {
  const { n, step, advance, seed } = fixture(t);
  seed(p);
  step(31);
  n.command(p, { op: 'sparkLater', id: sparkView(n, p)[0].id });
  advance(2 * day);
  seed(q);
  step(31);
  assert.ok(sparkView(n, q)[0].prepared);
  advance(day - 63);
  await n.chat(q, '散歩の歩数表示を実装した');
  n.command(p, { op: 'remind', minutes: 32, body: '水' });
  step(32);
  assert.equal(n.row("SELECT count(*) c FROM sparks WHERE state='later'").c, 1);
  assert.equal(n.row('SELECT origin FROM events WHERE sent=?', n.now()).origin, 'reminder');
  step(1);
  assert.equal(sparkView(n, p)[0].retry, 1);
  assert.equal(sparkView(n, p)[0].prepared, false);
  assert.ok(sparkView(n, q)[0].prepared);
  step(day);
  assert.equal(sparkView(n, q)[0].prepared, false);
});
test('PC and phone agree during rest, focus, pause and sleep without leaking project text', async (t) => {
  const { n, advance } = fixture(t);
  const phone = new Phone(n, p, 'https://navi.example', 'master', async () => {
    throw Error('offline');
  });
  const token = phone.redeem(phone.pair().url.split('=')[1]);
  async function check(mode: string) {
    const state = n.view(p).decisions.attention;
    assert.equal(state.mode, mode);
    assert.deepEqual((await phone.run(token, { op: 'view' })).attention, state);
    assert.ok(!JSON.stringify(state).includes('スマートグラス'));
  }
  await check('idle');
  await n.chat(p, 'スマートグラスが気になってる');
  advance(30);
  await check('curious');
  await n.chat(p, '今日は疲れた');
  await check('rest');
  n.command(p, { op: 'focus', minutes: 15 });
  await check('rest');
  advance(16);
  n.command(p, { op: 'pauseLearning' });
  await check('paused');
  advance(14 * 60);
  await check('sleep');
});
test('a blocked requested retry waits for the development question to be read', (t) => {
  const { n, step, advance, seed } = fixture(t);
  seed(p);
  step(31);
  n.command(p, { op: 'sparkLater', id: sparkView(n, p)[0].id });
  advance(3 * day);
  const id = n.enqueue(p, '確認', 'status');
  n.snapshot(p, id, {
    schema: 'negi-navi-status/1',
    key: 'review',
    observedAt: new Date(n.now()).toISOString(),
    expiresAt: new Date(n.now() + 2 * 60000).toISOString(),
  });
  step(0);
  assert.equal(n.view(p).decisions.attention.mode, 'consult');
  assert.equal(sparkView(n, p).length, 0);
  const event = n.row('SELECT id FROM events WHERE origin=?', 'task-' + id);
  n.command(p, { op: 'read', id: event.id });
  step(1);
  assert.equal(sparkView(n, p).length, 0);
  step(16);
  assert.equal(sparkView(n, p)[0].retry, 1);
  assert.equal(sparkView(n, p)[0].prepared, false);
});
