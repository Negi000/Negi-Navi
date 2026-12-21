import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Navi } from '../src/core.ts';
import { pairActivity, receiveActivity } from '../src/activity.ts';

const h = 3600000,
  d = 24 * h,
  p = '相棒',
  three = Date.parse('2026-05-13T03:00:00+09:00');
const seed = '相棒が少しずつ育つゲームを作りたい';
const what = '歩数表示を実装した';
function setup(t: test.TestContext, zone = 'Asia/Tokyo') {
  const dir = mkdtempSync(join(tmpdir(), 'navi-night-'));
  const file = join(dir, 'db.sqlite');
  let now = three - 90 * d;
  const clock = () => now;
  const n = new Navi(file, clock);
  t.after(() => {
    n.close();
    rmSync(dir, { recursive: true, force: true });
  });
  n.command(p, { op: 'profile', profile: { ...n.profile(), zone } });
  const at = (value: number) => (now = value);
  const tick = (value: number) => {
    at(value);
    n.tick();
    return n.view(p);
  };
  const add = () => receiveActivity(n, pairActivity(n, p), { prompts: [seed] });
  return { file, clock, n, tick, at, add };
}
test('03:00 consolidates a recovered episode, restart and focus defer a single 90-day revival', async (t) => {
  const { file, clock, n, tick, at, add } = setup(t);
  add();
  at(three - 8 * h);
  await n.chat(p, '歩数表示で詰まった');
  at(three - 7 * h);
  await n.chat(p, what);
  assert.equal(tick(three - 1).nights.length, 0);
  const night = tick(three);
  assert.equal(night.nights[0].stories[0].kind, '乗り越えたこと');
  assert.equal(night.sparks.length, 0);
  assert.equal(n.row('SELECT count(*) n FROM discoveries').n, 1);
  const next = new Navi(file, clock);
  try {
    at(three + 5 * h);
    next.command(p, { op: 'focus', minutes: 30 });
    next.tick();
    assert.equal(next.view(p).sparks.length, 0);
    at(three + 6 * h);
    next.tick();
    next.tick();
    const [s] = next.view(p).sparks;
    assert.equal(s.revived, true);
    assert.match(s.intro, /90日前/);
    assert.match(s.trial, /今の歩数表示/);
    assert.equal(next.row('SELECT count(*) n FROM nights').n, 1);
    assert.ok(!JSON.stringify(next.rows('SELECT * FROM nights')).includes('歩数'));
    assert.equal(next.view('別案件').sparks.length, 0);
  } finally {
    next.close();
  }
});
test('cold start catches up once, source edits invalidate both the proposal and the nightly record', async (t) => {
  const { n, tick, at, add } = setup(t);
  add();
  at(three - h);
  const r = await n.chat(p, what);
  assert.equal(tick(three + 6 * h).sparks.length, 1);
  n.command(p, { op: 'editEntry', id: r.id, version: 1, stage: 'done', body: 'UIを修正した' });
  const v = n.view(p);
  assert.equal(v.sparks.length, 0);
  assert.equal(v.nights.length, 0);
  assert.equal(v.events.length, 0);
});
test('mixed projects, AI ideas, unrelated news and private text do not become proposals', async (t) => {
  const { n, tick, at } = setup(t);
  n.capture('別案件', 'メモ', '本人', seed);
  n.capture(p, 'Gemini', 'AI', seed);
  assert.throws(() => n.capture(p, 'メモ', '本人', '秘密の育成機能'));
  n.capture(p, 'メモ', '本人', '非公開の育成機能');
  n.capture(p, 'メモ', '本人', '照明を音声で操作する案');
  at(three - h);
  await n.chat(p, what);
  const v = tick(three + 6 * h);
  assert.equal(v.nights.length, 1);
  assert.equal(v.sparks.length, 0);
});
test('learning pause prevents night review; notification switch permits journal only', async (t) => {
  const { n, tick, at, add } = setup(t);
  add();
  at(three - h);
  await n.chat(p, what);
  n.command(p, { op: 'pauseLearning' });
  tick(three);
  assert.equal(n.rows('SELECT * FROM nights').length, 0);
  n.command(p, { op: 'resumeLearning' });
  n.command(p, { op: 'profile', profile: { ...n.profile(), proactive: false } });
  at(three + d - h);
  await n.chat(p, '散歩の地図を試した');
  const v = tick(three + d + 6 * h);
  assert.equal(v.nights.length, 1);
  assert.equal(v.sparks.length, 0);
});
test('nightly interest counts distinct days and does not persist an inference as a preference', async (t) => {
  const { n, tick, at } = setup(t);
  for (let i = 0; i < 3; i++) {
    at(three + i * d - h);
    await n.chat(p, what);
    await n.chat(p, '散歩を試した');
    tick(three + i * d);
  }
  const v = n.view(p);
  assert.match(v.nights[0].trend, /散歩.*3日/);
  assert.equal(v.memories.length, 0);
  assert.equal(tick(three + 18 * d).nights.length, 0);
});
test('only explicit night model sees selected evidence once, never starts a task', async (t) => {
  const { n, tick, at, add } = setup(t);
  add();
  at(three - h);
  await n.chat(p, what);
  await n.chat(p, 'カメラを調べた');
  let calls = 0;
  n.gemini = async ({ input }) => {
    calls++;
    assert.ok(!input.includes('カメラ'));
    return JSON.stringify({
      hypothesis: '歩数と見た目を結ぶと変化が分かるか',
      trial: '二枚の画面を比較する',
      success: '進み具合を説明できる',
    });
  };
  tick(three);
  await n.think();
  assert.equal(calls, 0);
  n.nightEngine = { project: p, ask: n.gemini };
  await Promise.all([n.think(), n.think()]);
  assert.equal(calls, 1);
  const v = tick(three + 5 * h);
  assert.equal(v.sparks[0].trial, '二枚の画面を比較する');
  assert.equal(v.tasks.length, 0);
  n.command(p, { op: 'clearInbox' });
  assert.equal(n.view(p).sparks.length, 0);
});
test('malformed model output falls back to local reasoning and is never retried', async (t) => {
  const { n, tick, at, add } = setup(t);
  add();
  at(three - h);
  await n.chat(p, what);
  n.nightEngine = { project: p, ask: async () => '{invalid' };
  tick(three);
  await assert.rejects(n.think());
  await n.think();
  assert.match(tick(three + 5 * h).sparks[0].trial, /歩数/);
});
test('DST boundary uses local time, not a fixed UTC offset', async (t) => {
  const { n, tick, at } = setup(t, 'America/New_York');
  const end = Date.parse('2026-03-08T07:00:00Z');
  at(end - 23 * h - 1);
  n.capture(p, 'メモ', '本人', '前の夜に含める案');
  at(end - 23 * h);
  n.capture(p, 'メモ', '本人', '昨日の朝の案');
  at(end - 1);
  n.capture(p, 'メモ', '本人', '締切直前の案');
  at(end);
  n.capture(p, 'メモ', '本人', '翌日の案');
  assert.deepEqual(tick(end).nights[0].ideas, ['締切直前の案', '昨日の朝の案']);
});
test('later progress closes a previous night’s open thread; removing the old entry severs the link', async (t) => {
  const { n, tick, at } = setup(t);
  at(three - h);
  const r = await n.chat(p, '歩数表示で詰まった');
  assert.match(tick(three).nights[0].continuity, /続き/);
  at(three + d - h);
  await n.chat(p, what);
  assert.match(tick(three + d).nights[0].continuity, /進展/);
  n.command(p, { op: 'removeEntry', id: r.id, version: 1 });
  assert.equal(n.view(p).nights[0].continuity, '');
});
test('morning rechecks evidence even when the night model is awaiting an answer', async (t) => {
  const { n, tick, add, at } = setup(t);
  add();
  at(three - h);
  const r = await n.chat(p, what);
  tick(three);
  n.nightEngine = {
    project: p,
    ask: async () => {
      n.command(p, { op: 'removeEntry', id: r.id, version: 1 });
      return JSON.stringify({
        hypothesis: '思いついた仮説',
        trial: '試したい実験',
        success: '合格条件を満たす',
      });
    },
  };
  await n.think();
  assert.equal(n.thoughts.size, 0);
  assert.equal(tick(three + 5 * h).sparks.length, 0);
});
test('dismissed topic holds even if another archive idea becomes relevant', async (t) => {
  const { n, tick, at, add } = setup(t);
  add();
  n.capture(p, 'メモ', '本人', '育成ミニゲームに挑戦したい');
  at(three - h);
  await n.chat(p, what);
  const s = tick(three + 5 * h).sparks[0];
  n.command(p, { op: 'sparkPass', id: s.id });
  at(three + d - h);
  await n.chat(p, '歩数表示を試した');
  assert.equal(tick(three + d + 5 * h).sparks.length, 0);
});
test('newer resolution supersedes yesterday’s blocker before morning delivery', async (t) => {
  const { n, at, tick, add } = setup(t);
  add();
  at(three - h);
  await n.chat(p, '歩数表示で詰まった');
  tick(three);
  at(three + 2 * h);
  await n.chat(p, what);
  assert.equal(tick(three + 6 * h).sparks.length, 0);
});
test('a resurfaced idea can be postponed and rediscovered from a newer idea', (t) => {
  const { n, at, tick, add } = setup(t);
  add();
  at(three - h);
  n.capture(p, 'メモ', '本人', '歩数を見られるようにしたい');
  const first = tick(three + 5 * h).sparks[0];
  n.command(p, { op: 'sparkLater', id: first.id });
  assert.equal(tick(three + d + 5 * h).sparks.length, 0);
  assert.equal(tick(three + 3 * d + 5 * h).sparks[0].retry, 1);
});
test('optional values hint reuses one night slot, excludes diary titles and retracts after correction', async (t) => {
  const { n, tick, at, add } = setup(t);
  add();
  let i = 0;
  for (const topic of ['音声入力', '日誌表示'])
    for (const tail of ['が動かない', 'を試した', 'が直った', 'が楽しかった']) {
      at(three - (60 - i++) * d);
      await n.chat(p, topic + tail);
    }
  at(three - h);
  await n.chat(p, what);
  const requests: string[] = [];
  n.nightEngine = {
    project: p,
    values: true,
    ask: async (r) => {
      requests.push(JSON.stringify(r));
      return JSON.stringify({
        hypothesis: '歩数と姿を結ぶと分かりやすい',
        trial: '二つの姿を比べてみる',
        success: '違いが説明できる',
      });
    },
  };
  tick(three);
  await Promise.all([n.think(), n.think()]);
  assert.equal(requests.length, 1);
  assert.match(requests[0], /小さな達成/);
  assert.doesNotMatch(requests[0], /日誌表示|音声入力|楽しかった/);
  const [id, thought] = [...n.thoughts][0];
  assert.ok(n.nightThought(id, JSON.parse(thought.refs)));
  const e = n.diary(p).find((x) => x.body === '日誌表示が楽しかった')!;
  n.command(p, { op: 'removeEntry', id: e.turn, version: e.version });
  assert.equal(n.nightThought(id, JSON.parse(thought.refs)), undefined);
});
