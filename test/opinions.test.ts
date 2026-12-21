import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Navi } from '../src/core.ts';
import { Phone } from '../src/phone.ts';
import { review } from '../src/opinions.ts';
const p = '散歩',
  day = 86400000;
async function setup(t: TestContext) {
  let now = Date.parse('2026-05-02T10:00:00+09:00');
  const dir = mkdtempSync(join(tmpdir(), 'opinions-')),
    file = join(dir, 'db'),
    clock = () => now,
    n = new Navi(file, clock);
  t.after(() => {
    n.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await n.chat(p, 'スマートグラスが気になってる');
  now += day;
  const clue = await n.chat(p, '道案内を試した');
  now += 31 * 60000;
  n.tick();
  const s = n.view(p).sparks[0],
    id = s.id;
  n.command(p, { op: 'sparkSave', id });
  const get = () => review(n, p, id);
  const add = (detail: string, result: string) =>
    n.command(p, { op: 'recordTrial', id, latest: get().latest, detail, result });
  const step = (ms = day) => (now += ms);
  const night = () => (now = Date.parse('2026-05-04T03:00:00+09:00'));
  return { n, id, get, add, step, night, file, clock, s, clue };
}
test('a conditional change of mind survives restart without promoting repeated wins', async (t) => {
  const { n, id, get, step, file, clock, s } = await setup(t);
  assert.equal(get().current.key, 'pending');
  await n.chat(p, 'この前の案、屋内では役立った');
  assert.equal(get().current.key, 'helpful');
  step();
  await n.chat(p, 'この前の案、日差しの強い屋外では合わなかった');
  const r = get();
  assert.equal(r.current.key, 'mixed');
  assert.match(r.current.next, /明暗/);
  assert.equal(n.view(p).partner!.topics[0].delta, 0);
  assert.deepEqual(
    r.history.map((x) => x.then),
    ['試した条件では継続', '条件を分けて再検証'],
  );
  const answer = await n.chat(p, '前の案、今はどう思う？');
  assert.match(answer.answer, /再検証/);
  step(10 * day);
  const other = new Navi(file, clock);
  try {
    assert.equal(review(other, p, id).original?.goal, s.goal);
    assert.equal(review(other, p, id).current.key, 'mixed');
  } finally {
    other.close();
  }
  step(180 * day);
  assert.equal(get().current.key, 'pending');
  assert.equal(n.view(p).partner!.topics.length, 0);
});
test('outcome correction, repeated trials, removal, stale and private inputs', async (t) => {
  const { n, id, get, add } = await setup(t);
  add('屋内', 'helpful');
  add('屋内', 'helpful');
  add('駅前', 'helpful');
  assert.equal(get().history.length, 2);
  assert.equal(n.view(p).partner!.topics[0].helpful, 1);
  n.command(p, { op: 'evaluate', id, result: 'miss', version: 0 });
  assert.equal(get().current.key, 'mixed');
  n.command(p, { op: 'evaluate', id, result: 'none', version: 1 });
  assert.equal(get().current.key, 'helpful');
  assert.throws(() => add('秘密のデータ', 'cost'));
  assert.throws(() => n.command(p, { op: 'recordTrial', id, result: 'miss', detail: '屋外', latest: 0 }));
  assert.throws(() => n.command('別', { op: 'removeTrial', id, latest: get().latest, trial: get().latest }));
  add('屋外', 'cost');
  const last = get().latest;
  n.command(p, { op: 'removeTrial', id, trial: last, latest: last });
  assert.equal(get().current.key, 'helpful');
  n.command(p, { op: 'pauseLearning' });
  assert.throws(() => get());
  assert.throws(() => add('晴天', 'helpful'));
});
test('new observations can pause and reopen a test but cannot claim success', async (t) => {
  const { n, get, step, id } = await setup(t);
  step();
  await n.chat('別', '道案内が動かない');
  assert.equal(get().current.key, 'pending');
  await n.chat(p, '道案内が動かない');
  assert.equal(get().current.key, 'blocked');
  step();
  const done = await n.chat(p, '道案内が直った');
  assert.equal(get().current.key, 'ready');
  assert.equal(n.view(p).partner!.topics.length, 0);
  n.command(p, { op: 'removeEntry', id: done.id, version: 1 });
  assert.equal(get().current.key, 'blocked');
  n.command(p, { op: 'evaluate', id, result: 'adopted', version: 0 });
  assert.equal(get().current.key, 'pending');
});
test('references and trial data retract when their source is removed', async (t) => {
  const { n, add, get, s, clue } = await setup(t);
  add('屋外', 'miss');
  assert.ok(get().original);
  n.command(p, { op: 'removeEntry', id: clue.id, version: 1 });
  assert.equal(get().original, undefined);
  n.command(p, { op: 'dropIdea', id: s.seed });
  assert.equal(n.row('SELECT count(*) c FROM trials').c, 0);
  assert.deepEqual(n.rows('pragma foreign_key_check'), []);
});
test('phone evaluation is bound to selected saved proposal', async (t) => {
  const { n, id, get } = await setup(t);
  const phone = new Phone(n, p, 'https://phone.example');
  const token = phone.redeem(phone.pair().url.split('=')[1]);
  await phone.run(token, { op: 'recordTrial', event: id, latest: 0, detail: '短い経路', result: 'cost' });
  assert.equal(get().current.key, 'cost');
  const r = await phone.run(token, { op: 'talk', event: id, text: 'この案、今どう思う？' });
  assert.match(r.answer ?? '', /5分/);
  assert.equal(n.taskList(p).length, 0);
});
const model = JSON.stringify({
  hypothesis: '明るさまたは表示時刻の影響',
  trial: '明るさだけを変える',
  success: '同じ結果なら仮説を見直す',
});
test('night comparison needs separate opt-in and shares the slot across simultaneous ticks', async (t) => {
  const { n, add, get, night } = await setup(t);
  add('屋内', 'helpful');
  add('屋外', 'miss');
  night();
  n.tick();
  const calls: string[] = [];
  n.nightEngine = {
    project: p,
    judge: async (x, compare) => {
      assert.equal(compare, true);
      assert.equal(x.length, 3);
      calls.push('judge');
      return 0.95;
    },
    ask: async () => {
      calls.push('ask');
      return model;
    },
  };
  await n.think();
  assert.deepEqual(calls, []);
  n.nightEngine.compare = true;
  await Promise.all([n.think(), n.think()]);
  assert.deepEqual(calls, ['judge', 'ask']);
  assert.ok(get().extra);
  assert.equal(get().current.key, 'mixed');
  add('別の条件', 'cost');
  assert.equal(get().extra, undefined);
});
test('changed facts while waiting for judgment stop generation', async (t) => {
  const { n, add, night, get } = await setup(t);
  add('屋内', 'helpful');
  add('屋外', 'miss');
  night();
  n.tick();
  n.nightEngine = {
    project: p,
    compare: true,
    judge: async () => {
      add('雨', 'miss');
      return 1;
    },
    ask: async () => {
      throw Error('unexpected');
    },
  };
  await n.think();
  assert.equal(get().extra, undefined);
  assert.equal(n.view(p).decisions.thinking.generated, 0);
});
test('mixed feedback carries a comparison into another pitch on the same topic without biasing its rank', async (t) => {
  const { n, add, step } = await setup(t);
  add('屋内', 'helpful');
  add('屋外', 'miss');
  step(9 * day);
  await n.chat(p, 'スマートグラスで案内を実現したい');
  step(day);
  await n.chat(p, '地図を試した');
  step(31 * 60000);
  n.tick();
  const next = n.view(p).sparks.find((s) => s.state === 'open');
  assert.match(next?.trial ?? '', /使う場面を一つ/);
  assert.match(next?.success ?? '', /どちらの条件/);
  const before = n.row('SELECT count(*) c FROM trials').c;
  n.command(p, { op: 'sparkSave', id: next!.id });
  assert.match((await n.chat(p, 'この前の案、屋内では役立った')).answer, /どの案/);
  assert.equal(n.row('SELECT count(*) c FROM trials').c, before);
});
test('Teams completion is context only, and closing the task retracts it', async (t) => {
  const { n, step, get } = await setup(t);
  step();
  const task = n.enqueue(p, '地図', 'test');
  n.run('INSERT INTO tracking(task) VALUES(?)', task);
  n.run(
    "INSERT INTO reports(task,stage,body,at,seq) VALUES(?,'done','道案内のテストが終わった',?,1)",
    task,
    n.now(),
  );
  assert.equal(get().clue?.source, 'Teams');
  assert.equal(get().current.key, 'ready');
  n.run('UPDATE tasks SET closed=1 WHERE id=?', task);
  assert.equal(get().current.key, 'pending');
  assert.equal(get().history.length, 0);
});
