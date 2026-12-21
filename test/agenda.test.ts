import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { Navi } from '../src/core.ts';
import { Phone } from '../src/phone.ts';
import { agenda, runCycle, mindView } from '../src/agenda.ts';
import { readLimits, funds } from '../src/deliberation.ts';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { review } from '../src/opinions.ts';
const p = '相棒',
  hour = 3600000,
  day = 24 * hour,
  three = Date.parse('2027-05-13T03:00:00+09:00');
const answer = JSON.stringify({
  hypothesis: '歩数に応じて変わる',
  trial: '二枚の絵を比べる',
  success: '違いを一つ説明する',
});
async function setup(t: TestContext, mixed = false) {
  const dir = mkdtempSync(join(tmpdir(), 'mind-')),
    file = join(dir, 'n.sqlite');
  let now = three - 90 * day;
  const clock = () => now,
    n = new Navi(file, clock);
  t.after(() => {
    n.close();
    rmSync(dir, { recursive: true, force: true });
  });
  n.capture(p, 'メモ', '本人', '相棒が少しずつ育つゲームを作りたい');
  if (mixed) {
    now = three - 2 * day;
    await n.chat(p, 'スマートグラスが気になってる');
    now = three - 17 * hour;
    await n.chat(p, '道案内を試した');
    now += hour;
    n.tick();
    const id = n.view(p).sparks[0].id;
    n.command(p, { op: 'sparkSave', id });
    for (const [detail, result] of [
      ['屋内', 'helpful'],
      ['屋外', 'miss'],
    ])
      n.command(p, { op: 'recordTrial', id, latest: review(n, p, id).latest, detail, result });
  }
  now = three - hour;
  await n.chat(p, '歩数表示を実装した');
  now = three;
  n.tick();
  const calls: string[] = [];
  n.nightEngine = {
    project: p,
    compare: mixed,
    judge: async (_x, compare) => {
      calls.push(compare ? 'compare' : 'judge');
      return 0.9;
    },
    ask: async () => {
      calls.push('ask');
      return answer;
    },
  };
  return { n, file, clock, calls, step: (ms: number) => (now += ms) };
}
function reviewTask(n: Navi) {
  const id = n.enqueue(p, '確認', 'status');
  n.snapshot(p, id, {
    schema: 'negi-navi-status/1',
    key: 'review',
    observedAt: new Date(n.now()).toISOString(),
    expiresAt: new Date(n.now() + 2 * 60000).toISOString(),
  });
}
test('no valid agenda means no spending; urgent work postpones a hypothesis', async (t) => {
  const { n, calls, step } = await setup(t);
  reviewTask(n);
  assert.match(agenda(n, p).reason, /相談/);
  await runCycle(n);
  assert.deepEqual(calls, []);
  step(3 * 60000);
  n.tick();
  await runCycle(n);
  assert.deepEqual(calls, ['judge', 'ask']);
  assert.equal(n.thoughts.size, 1);
  n.command('別', { op: 'pauseLearning' });
  assert.equal(n.thoughts.size, 1);
  n.command(p, { op: 'pauseLearning' });
  assert.equal(n.thoughts.size, 0);
});
test('a consultation arriving during a judgment stops the second charge', async (t) => {
  const { n, calls } = await setup(t);
  n.nightEngine!.judge = async () => {
    reviewTask(n);
    return 0.99;
  };
  await runCycle(n);
  assert.equal(funds(n).judge.used, 1);
  assert.equal(funds(n).generate.used, 0);
  assert.deepEqual(calls, []);
  assert.match(mindView(n, p).last!.reason, /中止/);
});
test('weekly settings fail closed and exhausted judges cannot be bypassed', async (t) => {
  assert.throws(() => readLimits({ NAVI_WEEKLY_JUDGMENTS: '2.1' }));
  assert.throws(() => readLimits({ NAVI_WEEKLY_LOOKUPS: '5' }));
  for (const key of ['NAVI_WEEKLY_JUDGMENTS', 'NAVI_WEEKLY_GENERATIONS']) {
    const { n, calls } = await setup(t);
    n.limits = readLimits({ [key]: '0' });
    assert.equal(agenda(n, p).depth, 'local');
    await runCycle(n);
    assert.equal(calls.length, 0);
    assert.equal(n.rows('SELECT * FROM nightUsage').length, 0);
  }
});
test('one remaining generation is reserved for conflicting trials, with no unrelated idea excerpts', async (t) => {
  const { n, calls } = await setup(t, true);
  assert.equal(agenda(n, p).task, 'idea');
  n.limits.generate = 2;
  n.run("INSERT INTO nightUsage(day,task,generated) VALUES('20270512','idea',?)", three - day);
  assert.equal(agenda(n, p).task, 'trial');
  n.nightEngine!.judge = async (x, compare) => {
    assert.equal(compare, true);
    assert.doesNotMatch(x.join(''), /歩数/);
    calls.push('compare');
    return 0.9;
  };
  await runCycle(n);
  assert.deepEqual(calls, ['compare', 'ask']);
  assert.equal(funds(n).generate.left, 0);
});
test('snapshot is read only and identical on the phone; seven-day boundary releases capacity', async (t) => {
  const { n, step, calls } = await setup(t);
  n.limits.generate = 2;
  n.run("INSERT INTO nightUsage(day,task,generated) VALUES('20270506','idea',?)", three - 7 * day + 1);
  const phone = new Phone(n, p, 'https://example.org');
  const token = phone.redeem(phone.pair().url.split('=')[1]);
  const screen = n.view(p).decisions.mind;
  assert.equal(screen.depth, 'local');
  assert.deepEqual((await phone.run(token, { op: 'view' })).mind, screen);
  assert.doesNotMatch(JSON.stringify(screen), /歩数|育つ/);
  assert.deepEqual(calls, []);
  step(1);
  assert.equal(agenda(n, p).depth, 'judge');
  await runCycle(n);
  assert.equal(funds(n).generate.used, 1);
});
test('parallel processes share one lease and a failed generation still counts after restart', async (t) => {
  const { n, file, clock } = await setup(t);
  let requests = 0;
  n.nightEngine!.ask = async () => {
    requests++;
    throw Error('timeout');
  };
  const other = new Navi(file, clock);
  other.nightEngine = n.nightEngine;
  try {
    const first = runCycle(n);
    await runCycle(other);
    await assert.rejects(first, /timeout/);
    await runCycle(other);
    assert.equal(requests, 1);
    assert.equal(funds(other).generate.used, 1);
    assert.equal(other.rows('SELECT * FROM cycle').length, 0);
  } finally {
    other.close();
  }
});
test('custom quiet hours: night and research compete, only one runs and explicit zero stops lookup', async (t) => {
  const { n, step, calls } = await setup(t);
  n.command(p, { op: 'profile', profile: { ...n.profile(), quietStart: 0, quietEnd: 1 } });
  n.capture(p, 'メモ', '本人', 'スマートグラスが気になってる');
  n.research = {
    project: p,
    request: async () => {
      calls.push('lookup');
      throw Error('offline');
    },
  };
  n.command(p, { op: 'memory', kind: '好み', name: '案内', value: '地図アプリが好き', version: 0 });
  step(20 * 60000);
  await runCycle(n);
  assert.deepEqual(calls, ['judge', 'ask']);
  assert.equal(agenda(n, p).depth, 'lookup');
  n.limits.lookup = 0;
  await runCycle(n);
  assert.equal(funds(n).lookup.used, 0);
  n.limits.lookup = 1;
  await runCycle(n);
  assert.deepEqual(calls, ['judge', 'ask', 'lookup']);
  assert.equal(funds(n).lookup.left, 0);
});
test('an ineligible Git discovery cannot block a separate opted-in comparison or leak into it', async (t) => {
  const { n, calls } = await setup(t, true);
  n.gitContext = {
    checked: n.now(),
    project: p,
    items: [
      {
        kind: 'git',
        label: 'Git',
        body: '歩数表示を実装した internalOnly',
        at: n.now() - hour,
        id: 'private',
        version: 1,
      },
    ],
  };
  n.run(
    'UPDATE discoveries SET refs=? WHERE project=?',
    JSON.stringify([{ kind: 'git', id: 'private', version: 1 }]),
    p,
  );
  assert.equal(agenda(n, p).task, 'trial');
  n.nightEngine!.judge = async (x, pair) => {
    assert.ok(pair);
    assert.doesNotMatch(x.join(''), /internalOnly|歩数/);
    calls.push('compare');
    return 0.95;
  };
  await runCycle(n);
  assert.deepEqual(calls, ['compare', 'ask']);
});
test('stored listening preference downgrades discretionary work and a project-specific pause remains local', async (t) => {
  const { n } = await setup(t);
  const row = n.row('SELECT turn FROM diary WHERE project=?', p);
  n.command(p, { op: 'support', id: row.turn, style: 'listen' });
  const second = await n.chat(p, 'テストで詰まった');
  n.run("UPDATE diary SET day='20270512',at=? WHERE turn=?", n.now() - day, second.id);
  n.command(p, { op: 'support', id: second.id, style: 'listen' });
  assert.equal(n.relationship(p).style, 'listen');
  n.run('UPDATE turns SET at=? WHERE id=?', n.now() - hour, second.id);
  assert.equal(agenda(n, p).depth, 'idle');
  assert.match(agenda(n, p).reason, /聞く/);
  n.command('別', { op: 'pauseLearning' });
  assert.equal(n.learning(p), true);
});
test('the visible persona decision follows the actual layer order without rewriting shared defaults', async (t) => {
  const { n, step } = await setup(t);
  await n.chat(p, '番号付きで');
  await n.chat(p, '番号付きで');
  n.command(p, { op: 'approve', id: n.row("SELECT id FROM proposals WHERE lesson='steps'").id });
  await n.chat(p, '短めの回答だと助かる');
  await n.chat(p, '短めの回答だと助かる');
  assert.match(mindView(n, p).persona, /番号付き（承認した成長）/);
  await n.chat(p, 'この案件では短く答えて');
  await n.chat(p, '今日は番号付きで');
  assert.match(mindView(n, p).persona, /番号付き（今日の指定）/);
  step(day);
  assert.match(mindView(n, p).persona, /短く（案件の記憶）/);
  assert.equal(n.effective(p).style, 'brief');
  assert.equal(n.profile().style, 'normal');
  assert.match(mindView(n, '別案件').persona, /番号付き（承認した成長）/);
});
