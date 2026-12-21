import { test } from 'node:test';
import assert from 'node:assert/strict';
import { life } from '../src/life.ts';
import { Navi } from '../src/core.ts';
import { supportIntent } from '../src/domain.ts';

const p = '地図';
function setup(t: test.TestContext) {
  let now = Date.parse('2026-03-10T09:00+09:00');
  const n = new Navi(':memory:', () => now);
  t.after(() => n.close());
  return {
    n,
    say: async (s: string) => (await n.chat(p, s)).answer,
    advance: (minutes: number) => (now += minutes * 60000),
  };
}

test('daily life replay preserves silence, admits a timely offer, and reconnects once', async () => {
  const r = await life();
  assert.deepEqual(r.absent, Array(9).fill(0));
  assert.deepEqual(
    r.brainstorm.map((s) => [s.early, s.after, s.pass]),
    [
      [0, 1, true],
      [0, 0, false],
      [0, 0, true],
    ],
  );
  assert.match(r.resume.answer, /描画処理/);
  assert.equal(r.back.answer, 'おかえり。');
  assert.doesNotMatch(r.focused + r.again, /約束/);
  assert.match(r.recall, /91日前の約束.*歩数表示/);
  assert.ok(r.resting);
  const lines = r.development.map((x) => x.answer);
  assert.equal(lines.filter((x) => x.includes('ナギ')).length, 1);
  assert.notEqual(lines[1], lines[2]);
  assert.match(lines[3], /どういたしまして/);
  const stuck = r.development.filter((x) => x.user === '同期処理が動かない');
  assert.equal(stuck.filter((x) => x.answer.includes('？')).length, 1);
  assert.equal(new Set(stuck.map((x) => x.answer)).size, 3);
  assert.doesNotMatch(lines[7], /同期処理/);
  assert.match(lines[10], /原因が分かった/);
  assert.doesNotMatch(lines[11], /「同期処理の原因が分かった」/);
  assert.match(lines[18], /寂しい/);
  assert.doesNotMatch(
    r.listen
      .slice(0, 3)
      .map((x) => x.answer)
      .join(''),
    /？|記憶の検索|提案|手順/,
  );
  assert.match(r.listen[3].answer, /地図.*実際/);
});

test('one conversation can override learned advice without retraining', async (t) => {
  const { say, n, advance } = setup(t);
  for (let i = 0; i < 2; i++) {
    await say('保存処理が動かない');
    await say('提案が助かった');
    advance(1440);
  }
  assert.equal(n.relationship(p).style, 'plan');
  await say('今はただ聞いてほしい');
  await say('一日かかったんだよね');
  assert.doesNotMatch(await say('音声処理が進まない'), /切り分け|比べ|？/);
  assert.equal(n.listening('別'), false);
  assert.match(await say('一緒に整理して'), /音声処理/);
  assert.equal(n.listening(p), false);
  await say('聞いてほしい');
  advance(16);
  assert.match(await say('描画処理が進まない'), /切り分け/);
  assert.equal(n.relationship(p).days.length, 2);
});

test('quiet greetings never surface work, explicit recall still works, one reminder per entry', async (t) => {
  const { say, advance } = setup(t);
  await say('明日は描画処理を直す');
  advance(1440);
  await say('今日はそっとして');
  assert.doesNotMatch(await say('おはよう'), /描画/);
  assert.match(await say('前回の続き'), /描画/);
  advance(1440);
  assert.match(await say('おはよう'), /描画/);
  advance(1440);
  assert.doesNotMatch(await say('おはよう'), /描画/);
  await say('描画処理の原因が分かった');
  advance(1440);
  await say('今日は疲れた');
  assert.doesNotMatch(await say('こんにちは'), /描画/);
  await say('もう大丈夫');
  assert.match(await say('こんにちは'), /原因/);
});

test('bright expression does not override rest or a request for listening', async (t) => {
  const { n, say } = setup(t);
  n.command(p, { op: 'expression', level: 'bright' });
  assert.doesNotMatch(await say('テストが通った。今日はもう疲れた'), /！|うれしい|？/);
  assert.equal(n.diary(p)[0].stage, 'done');
  await say('聞いてほしい');
  assert.doesNotMatch(await say('通信処理の原因が分かった'), /前進|！|？/);
  assert.match(await say('おやすみ'), /おやすみ/);
});

test('only direct loneliness statements, no third-party or hypothetical emotion', async (t) => {
  const { n, say } = setup(t);
  for (const s of [
    '「寂しい」って台詞',
    '一人で開発してると寂しい？',
    '一人で開発してると寂しくない',
    '友達が寂しい',
    '寂しいときのUIを作りたい',
  ])
    assert.equal(supportIntent(s), undefined);
  await say('今日は敬語で');
  assert.match(await say('一人で開発してると寂しい'), /話しましょう/);
  assert.equal(n.diary(p).length, 0);
  assert.equal(n.relationship(p).style, null);
});

test('sorting cannot bring back an old or unrelated problem', async (t) => {
  const { say, n, advance } = setup(t);
  await say('同期処理が動かない');
  assert.doesNotMatch((await n.chat('別', '一緒に整理して')).answer, /同期処理/);
  advance(16);
  assert.doesNotMatch(await say('一緒に整理して'), /同期処理/);
});

test('three quick milestones do not repeat a stock celebration', async (t) => {
  const { say } = setup(t);
  const replies = [];
  for (const s of ['地図を実装した', '歩数表示を実装した', '履歴表示を実装した']) replies.push(await say(s));
  assert.equal(new Set(replies).size, 3);
  assert.match(replies[2], /履歴表示/);
});
