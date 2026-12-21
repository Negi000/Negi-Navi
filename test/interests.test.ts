import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Navi } from '../src/core.ts';
import { Phone } from '../src/phone.ts';
const p = '相棒',
  day = 86400000,
  minute = 60000;
function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'interests-')),
    file = join(dir, 'n.db');
  let time = Date.parse('2026-05-01T10:00:00+09:00');
  const clock = () => time,
    n = new Navi(file, clock);
  t.after(() => {
    n.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const step = (ms: number) => (time += ms);
  const tick = () => {
    step(31 * minute);
    n.tick();
    return n.view(p);
  };
  return { n, file, clock, step, tick };
}
test('a question crosses a restart and three weeks, waits for progress, never dispatches', async (t) => {
  const { n, file, clock, step, tick } = setup(t);
  await n.chat(p, 'いつか相棒が育つゲームを作りたい');
  assert.equal(tick().interests.length, 1);
  step(21 * day);
  const other = new Navi(file, clock);
  try {
    assert.equal(other.view(p).interests.length, 1);
    await other.chat('別案件', '歩数表示を実装した');
    await other.chat(p, 'カメラを調べた');
    assert.equal(tick().sparks.length, 0);
    await other.chat(p, '歩数表示を実装した');
    const v = tick();
    assert.match(v.sparks[0].question ?? '', /相棒/);
    assert.match(v.sparks[0].trial, /歩数/);
    assert.equal(v.interests.length, 0);
    assert.equal(tick().events.length, 1);
    assert.equal(v.tasks.length, 0);
  } finally {
    other.close();
  }
});
test('blocker plus newly isolated condition yields a comparison, resolution retracts it', async (t) => {
  const { n, step, tick } = setup(t);
  await n.chat(p, '音声認識が動かない');
  step(12 * day);
  await n.chat(p, '音声認識の原因は雑音だと分かった');
  const v = tick();
  assert.match(v.sparks[0].trial, /雑音/);
  assert.match(v.sparks[0].success, /失敗/);
  await n.chat(p, '音声認識が直った');
  assert.equal(tick().sparks.length, 0);
  assert.equal(n.view(p).interests.length, 0);
  assert.equal(n.view(p).events.length, 0);
});
test('deleting the diary source removes linked material, including its derived proposal', async (t) => {
  const { n, step, tick } = setup(t);
  const turn = await n.chat(p, '次は日誌を作る');
  step(day);
  await n.chat(p, 'SNSの投稿画面を実装した');
  assert.match(tick().sparks[0].trial, /下書き/);
  n.command(p, { op: 'removeEntry', id: turn.id, version: 1 });
  assert.equal(tick().sparks.length, 0);
  assert.equal(n.row("SELECT count(*) n FROM ideas WHERE source='日誌の問い'").n, 0);
  assert.deepEqual(n.rows('pragma foreign_key_check'), []);
});
test('repeated trials on distinct days prompt a controlled comparison, never an inferred preference', async (t) => {
  const { n, step, tick } = setup(t);
  await n.chat(p, '音声認識を試した');
  step(minute);
  await n.chat(p, '音声認識を調べた');
  assert.equal(tick().sparks.length, 0);
  step(day);
  await n.chat(p, '音声認識を検証した');
  assert.match(tick().sparks[0].trial, /違いを一つ/);
  assert.equal(n.view(p).memories.length, 0);
});
test('phone can retire a question without losing source; no cross project or paused writes', async (t) => {
  const { n, step, tick } = setup(t);
  const phone = new Phone(n, p, 'https://phone.example');
  const token = phone.redeem(phone.pair().url.split('=')[1]);
  await phone.run(token, { op: 'talk', text: 'スマートグラスが気になってる' });
  const [v] = n.view(p).interests;
  assert.throws(() => n.command('別', { op: 'closeInterest', id: v.id }));
  await phone.run(token, { op: 'closeInterest', id: v.id });
  step(4 * day);
  await n.chat(p, '道案内を試した');
  assert.equal(tick().sparks.length, 0);
  assert.equal(n.view(p).interests[0].closed, true);
  n.command(p, { op: 'pauseLearning' });
  assert.equal(n.view(p).interests.length, 0);
  n.command(p, { op: 'resumeLearning' });
  n.command(p, { op: 'resumeInterest', id: v.id });
  assert.match(tick().sparks[0].trial, /経路/);
});
test('new Teams work connects to a past idea under focus without sending anything', async (t) => {
  const { n, step, tick } = setup(t);
  await n.chat(p, 'いつか相棒が育つゲームを作りたい');
  step(5 * day);
  const task = n.enqueue(p, '試作', 'fixture');
  n.run('INSERT INTO tracking(task) VALUES(?)', task);
  n.run(
    "INSERT INTO reports(task,stage,body,at,seq) VALUES(?,'done','歩数表示を実装した',?,1)",
    task,
    n.now(),
  );
  n.command(p, { op: 'focus', minutes: 45 });
  assert.equal(tick().sparks.length, 0);
  const v = tick();
  assert.match(v.sparks[0].reason[0].label, /Teams/);
  assert.equal(v.tasks.length, 1);
});
test('private, quoted, assistant and paused inputs do not start questions', async (t) => {
  const { n, tick } = setup(t);
  await n.chat(p, 'オフレコ。音声認識が気になる');
  await n.chat(p, '「スマートグラスが気になる」');
  n.capture(p, 'Gemini', 'AI', '育成ゲームを作りたい');
  n.command(p, { op: 'pauseLearning' });
  await n.chat(p, '音声認識が動かない');
  n.command(p, { op: 'resumeLearning' });
  assert.equal(tick().interests.length, 0);
});
test('correcting a later entry to done withdraws a pending test for the original issue', async (t) => {
  const { n, step, tick } = setup(t);
  await n.chat(p, '音声認識が動かない');
  step(day);
  const clue = await n.chat(p, '音声認識の原因は雑音だと分かった');
  assert.match(tick().sparks[0].trial, /雑音/);
  n.command(p, { op: 'editEntry', id: clue.id, version: 1, body: '音声認識が直った', stage: 'done' });
  assert.equal(tick().sparks.length, 0);
  assert.equal(n.row("SELECT count(*) total FROM events WHERE status='unread'").total, 0);
});
