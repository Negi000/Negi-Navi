import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Navi } from '../src/core.ts';
import { decisionsAPI, route } from '../src/thinking.ts';
import { pairActivity, receiveActivity } from '../src/activity.ts';
import { candidates } from '../src/night.ts';
const p = '相棒',
  day = '20260513',
  hour = 3600000,
  three = Date.parse('2026-05-13T03:00:00+09:00');
const trial = JSON.stringify({
  hypothesis: '歩数で見た目が変わる',
  trial: '二枚の絵を比較する',
  success: '差を説明できる',
});
async function fixture(t: test.TestContext, empty = false) {
  const dir = mkdtempSync(join(tmpdir(), 'navi-thinking-')),
    file = join(dir, 'test.db');
  let now = three - 90 * 24 * hour;
  const clock = () => now;
  const n = new Navi(file, clock);
  t.after(() => {
    n.close();
    rmSync(dir, { recursive: true, force: true });
  });
  if (!empty) {
    receiveActivity(n, pairActivity(n, p), { prompts: ['相棒が少しずつ育つゲームを作りたい'] });
    now = three - hour;
    await n.chat(p, '歩数表示を実装した');
    await n.chat('別案件', '歩数の秘密');
  }
  now = three;
  n.tick();
  const calls: string[] = [];
  const engine = {
    project: p,
    judge: async (data: string[]) => {
      calls.push('judge');
      assert.equal(data.length, 2);
      assert.doesNotMatch(data.join(''), /秘密/);
      return 0.81;
    },
    ask: async () => {
      calls.push('generate');
      return trial;
    },
  };
  n.nightEngine = engine;
  return { n, engine, calls, file, clock, at: (v: number) => (now = v) };
}
test('no activity over seven nights never calls either provider', async (t) => {
  const { n, at, calls } = await fixture(t, true);
  for (let i = 0; i < 7; i++) {
    at(three + i * 24 * hour);
    n.tick();
    await n.think();
  }
  assert.deepEqual(calls, []);
});
test('one relevant link uses Decisions then deep generation at most once, even across restart', async (t) => {
  const { n, calls, engine, file, clock } = await fixture(t);
  await Promise.all([n.think(), n.think()]);
  assert.deepEqual(calls, ['judge', 'generate']);
  assert.equal(n.thoughts.size, 1);
  const other = new Navi(file, clock);
  try {
    other.nightEngine = engine;
    other.tick();
    await other.think();
    assert.equal(other.view(p).decisions.thinking.generated, 1);
  } finally {
    other.close();
  }
  assert.deepEqual(calls, ['judge', 'generate']);
  assert.equal(n.view('別案件').decisions.thinking.judged, 0);
  assert.equal(n.taskList(p).length, 0);
});
test('low probability saves the generation and leaves a usable local trial', async (t) => {
  const { n, engine, calls, at } = await fixture(t);
  engine.judge = async () => 0.79;
  await n.think();
  assert.deepEqual(calls, []);
  assert.equal(n.view(p).decisions.thinking.judged, 1);
  at(three + 5 * hour);
  n.tick();
  assert.match(n.view(p).sparks[0].trial, /歩数/);
});
test('quiet request while awaiting assessment cancels generation', async (t) => {
  const { n, engine, calls } = await fixture(t);
  engine.judge = async () => {
    await n.chat(p, '今日は静かにして');
    return 1;
  };
  await n.think();
  assert.deepEqual(calls, []);
  assert.match(n.view(p).decisions.thinking.status, /中止/);
});
test('timeout cannot spend twice or trigger generation', async (t) => {
  const { n, engine, calls } = await fixture(t);
  engine.judge = async () => {
    calls.push('timeout');
    throw new Error('timeout');
  };
  await assert.rejects(n.think());
  await n.think();
  assert.deepEqual(calls, ['timeout']);
});
test('strong support bypasses assessment, git stays local, focus prevents both', async (t) => {
  const { n, calls } = await fixture(t);
  const item = candidates(n, day, n.now())[0];
  const more = { ...item.evidence[0], kind: 'memory' as const, body: '育成ゲームを作りたい' };
  assert.equal(route(n, p, day, { ...item, evidence: [...item.evidence, more] }, true), 'deep');
  assert.equal(route(n, p, day, { ...item, evidence: [{ ...more, kind: 'git' }] }, true), 'local');
  n.command(p, { op: 'focus', minutes: 30 });
  await n.think();
  assert.deepEqual(calls, []);
});
test('Decisions adapter validates the named predicate and fails closed', async () => {
  for (const probability of [0.8, -1, 2, null, '1']) {
    const judge = decisionsAPI('dummy', async (url, opts) => {
      assert.equal(url, 'https://api.openai.com/v1/decisions');
      const req = JSON.parse(String(opts?.body));
      assert.equal(req.model, 'gpt-6-luna');
      assert.equal(req.questions[0].type, 'predicate');
      return Response.json({ answers: [{ name: 'worth_trial', type: 'predicate', probability }] });
    });
    if (probability === 0.8) assert.equal(await judge(['過去', '今']), probability);
    else await assert.rejects(judge(['過去', '今']));
  }
});
