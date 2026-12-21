import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Navi } from '../src/core.ts';
import { pairActivity, receiveActivity } from '../src/activity.ts';
import { refreshGit } from '../src/sparks.ts';
import { ingest } from '../src/collect.ts';
const p = '散歩アプリ',
  minute = 60000,
  day = 1440 * minute;
const seed = '散歩した分だけ相棒の見た目が変わったら面白そう';
const note = '小さな相棒を育てるゲームが好き';
function setup(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'navi-spark-'));
  let now = Date.parse('2026-04-09T01:00:00Z');
  const file = join(dir, 'navi.db');
  const clock = () => now;
  const n = new Navi(file, clock);
  t.after(() => {
    n.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const key = pairActivity(n, p);
  const prompt = (...prompts: string[]) => receiveActivity(n, key, { prompts });
  const remember = (project = p, value = note, version = 0) =>
    n.command(project, { op: 'memory', kind: '好み', name: '遊び方', value, version });
  const step = (dt = 31 * minute) => {
    now += dt;
    n.tick();
    return n.view(p).sparks;
  };
  return { n, clock, file, dir, prompt, remember, step };
}
test('multiple tentative ideas are private, reject quoted/withdrawn material, no evidence no pitch', (t) => {
  const { n, prompt, step, remember } = setup(t);
  remember('別案件');
  const two = seed + '。音声で照明を操作できないかな？';
  assert.equal(
    prompt(two, two, '秘密。' + seed, '友人が' + seed, '散歩ゲームを作りたい。でもやっぱりやめた', '雑談')
      .added,
    2,
  );
  assert.equal(n.view(p).workshop.list.length, 2);
  assert.equal(step().length, 0);
  assert.equal(n.view(p).memories.length, 0);
  assert.equal(n.view(p).tasks.length, 0);
});
test('Gemini + past memory + recent journal produce one concrete trial, source edits invalidate it', async (t) => {
  const { n, step, prompt, remember } = setup(t);
  remember();
  await n.chat(p, '散歩の歩数表示を実装した');
  prompt(seed);
  assert.equal(step(29 * minute).length, 0);
  const [s] = step(minute);
  assert.deepEqual(
    s.reason.map((x) => x.label),
    ['記憶', '日誌・達成'],
  );
  assert.match(s.trial, /歩数/);
  assert.equal(n.view(p).events.length, 1);
  assert.throws(() => n.command('別', { op: 'sparkSave', id: s.id }));
  remember(p, 'パズルが好き', 1);
  assert.equal(n.view(p).sparks.length, 0);
  assert.equal(n.view(p).events.length, 0);
  assert.throws(() => n.command(p, { op: 'sparkSave', id: s.id }));
});
test('quiet time, pause, focus, proactive switch and tiredness defer delivery', async (t) => {
  const { n, remember, step, prompt } = setup(t);
  remember();
  prompt(seed);
  n.command(p, { op: 'pauseLearning' });
  assert.equal(step().length, 0);
  n.command(p, { op: 'resumeLearning' });
  n.command(p, { op: 'focus', minutes: 30 });
  assert.equal(step(minute).length, 0);
  await n.chat(p, '今日は疲れた');
  assert.equal(step().length, 0);
  n.command(p, { op: 'profile', profile: { ...n.profile(), proactive: false } });
  assert.equal(step(7 * 60 * minute).length, 0);
  n.command(p, { op: 'profile', profile: { ...n.profile(), proactive: true } });
  assert.equal(step(6 * 60 * minute).length, 0);
  assert.equal(step(10 * 60 * minute).length, 1);
});
test('one retry, bookmark survives reboot, clearing source removes linked proposal', (t) => {
  const { n, step, prompt, remember, file, clock } = setup(t);
  remember();
  prompt(seed);
  const [first] = step();
  n.command(p, { op: 'sparkLater', id: first.id });
  assert.equal(step(day).length, 0);
  const [s] = step(2 * day);
  assert.equal(s.retry, 1);
  assert.throws(() => n.command(p, { op: 'sparkLater', id: s.id }));
  n.command(p, { op: 'sparkSave', id: s.id });
  const other = new Navi(file, clock);
  try {
    other.tick();
    assert.equal(other.view(p).sparks[0].state, 'saved');
    assert.equal(other.view(p).events.length, 0);
    other.command(p, { op: 'clearInbox' });
    assert.equal(other.view(p).sparks.length, 0);
    assert.equal(other.row('SELECT COUNT(*) n FROM sparks').n, 0);
  } finally {
    other.close();
  }
});
test('pass mutes the same subject across variations, no implicit AI attribution', (t) => {
  const { n, step, prompt, remember } = setup(t);
  remember();
  ingest(n, p, [{ source: 'Gemini', speaker: 'AI', body: seed, stamp: '1' }], 'file-A');
  assert.equal(step().length, 0);
  prompt(seed);
  const [s] = step();
  n.command(p, { op: 'sparkPass', id: s.id });
  prompt('散歩をゲームにできたら面白い');
  assert.equal(step(8 * day).length, 0);
});
test('working task is usable only during its observation window', (t) => {
  const { n, step, clock, prompt } = setup(t);
  prompt(seed);
  const id = n.enqueue(p, '歩数の表示を調整', 'sample');
  step(29 * minute);
  n.snapshot(p, id, {
    schema: 'negi-navi-status/1',
    key: 'working',
    observedAt: new Date(clock()).toISOString(),
    expiresAt: new Date(clock() + 2 * minute).toISOString(),
  });
  const [s] = step(minute);
  assert.match(s.reason[0].label, /作業中/);
  assert.equal(step(2 * minute).length, 0);
});
test('real Git log supplies recent work only for the configured project and never persists the subject', async (t) => {
  const { dir, n, prompt, step, clock } = setup(t);
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', dir, ...args], {
      env: {
        ...process.env,
        GIT_AUTHOR_DATE: new Date(clock()).toISOString(),
        GIT_COMMITTER_DATE: new Date(clock()).toISOString(),
      },
    });
  git('init', '-q');
  git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.org',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    '散歩画面の表示を試作',
  );
  prompt(seed);
  step(29 * minute);
  await refreshGit(n, dir, '別');
  assert.equal(step(minute).length, 0);
  await refreshGit(n, dir, p);
  const [s] = step(minute);
  assert.match(s.reason[0].label, /Git/);
  assert.ok(!JSON.stringify(n.rows('SELECT * FROM events')).includes('散歩画面'));
  assert.equal(step(21 * minute).length, 0);
});
test('one hop via older idea ties a daily diary to current publishing work', async (t) => {
  const { n, step, prompt } = setup(t);
  n.capture(p, 'メモ', '本人', '音声を文字にして日誌に残す案');
  await n.chat(p, 'SNSの投稿画面を実装した');
  step(minute);
  prompt('音声メモを自動でまとめられたら便利');
  const [s] = step();
  assert.equal(s.reason.length, 2);
  assert.match(s.reason[1].why, /過去の案/);
  assert.match(s.trial, /下書き/);
  assert.equal(n.view(p).tasks.length, 0);
});
test('ranks a three-source connection ahead of a newer pair, enforces one offer per day', async (t) => {
  const { n, step, prompt, remember } = setup(t);
  remember();
  await n.chat(p, '散歩の記録を実装した');
  n.capture(p, 'メモ', '本人', '家電を操作する案');
  step(minute);
  prompt(seed);
  step(minute);
  prompt('音声で操作できたら便利');
  const [s] = step();
  assert.equal(s.body, seed);
  n.command(p, { op: 'sparkSave', id: s.id });
  assert.equal(step(60 * minute).filter((x) => x.state === 'open').length, 0);
  const next = step(day).find((x) => x.state === 'open');
  assert.match(next!.body, /音声/);
});
