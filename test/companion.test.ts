import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Navi } from '../src/core.ts';
const P = '試作',
  D = 86400000;
function fixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'navi-story-'));
  let now = Date.parse('2026-05-07T02:00Z');
  const open = () => new Navi(join(dir, 'db'), () => now);
  let n = open();
  t.after(() => {
    n.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    get n() {
      return n;
    },
    restart() {
      n.close();
      n = open();
    },
    advance(days = 1) {
      now += days * D;
    },
    chat: async (s: string) => (await n.chat(P, s)).answer,
  };
}
test('a discovery survives restarts without being mistaken for a fix; completion closes only its subject', async (t) => {
  const f = fixture(t);
  await f.chat('通信処理が動かない');
  await f.chat('今日はセーブ機能で詰まった');
  await f.chat('セーブ機能の原因が分かった');
  assert.match(await f.chat('今日の振り返り'), /行き詰まり.*セーブ機能.*\n.*発見.*原因/);
  f.advance();
  f.restart();
  assert.match(await f.chat('おはよう'), /原因が分かった/);
  assert.doesNotMatch(await f.chat('こんにちは'), /原因が分かった/);
  assert.match(await f.chat('やっとセーブ機能が直った！'), /5月7日.*原因/);
  assert.match(await f.chat('前回の続き'), /通信処理/);
  assert.equal(f.n.view(P).journal.stats.days, 2);
  assert.equal(f.n.view('別').journal.stats.total, 0);
});
test('historical search reaches past the latest sixty, across years', async (t) => {
  const f = fixture(t);
  await f.chat('初めて星のゲームを公開した');
  f.advance(730);
  for (let i = 0; i < 64; i++) await f.chat('試作品' + i + 'を作った');
  assert.equal(f.n.view(P).journal.entries.length, 60);
  assert.match(await f.chat('前に星のゲームのこと覚えてる？'), /2026年.*公開した/);
  assert.equal(f.n.view(P, '星のゲーム').journal.entries.length, 1);
  assert.doesNotMatch(await f.chat('今日のまとめ'), /星のゲーム/);
});
test('different days teach support, silence and repeated same-day votes do not; rest takes priority', async (t) => {
  const f = fixture(t);
  for (let i = 0; i < 2; i++) {
    await f.chat('描画処理が動かない');
    await f.chat('聞いてくれて助かった');
  }
  assert.equal(f.n.relationship(P).style, null);
  f.advance();
  await f.chat('音声処理が動かない');
  await f.chat('聞いてくれてありがとう');
  f.restart();
  assert.equal(f.n.relationship(P).style, 'listen');
  assert.equal(f.n.relationship('他').style, null);
  assert.match(await f.chat('処理が進まない'), /聞いてる/);
  assert.match(await f.chat('テストが通らない。今日はここまで'), /休んで/);
  assert.equal(f.n.diary(P)[0].stage, 'stuck');
  assert.match(await f.chat('今日はもう疲れた'), /聞いてる/);
  f.advance(91);
  assert.equal(f.n.relationship(P).style, null);
  assert.equal(f.n.view(P).journal.stats.days, 2);
});
test('preference can change or reset; one-day choice is isolated', async (t) => {
  const f = fixture(t);
  for (const style of ['plan', 'plan', 'listen', 'listen', 'listen']) {
    const r = await f.n.chat(P, '保存機能で詰まった');
    assert.throws(() => f.n.command('別', { op: 'support', id: r.id, style }));
    f.n.command(P, { op: 'support', id: r.id, style });
    if (f.n.relationship(P).days.length === 2) {
      assert.match(await f.chat('テストで詰まった'), /切り分け/);
      assert.doesNotMatch(await f.chat('今日は話を聞いて'), /切り分け/);
    }
    f.advance();
  }
  assert.equal(f.n.relationship(P).style, 'listen');
  f.n.command(P, { op: 'resetSupport' });
  assert.equal(f.n.relationship(P).style, null);
});
test('diary edit invalidates old context, deletion removes its vote and clear cascades', async (t) => {
  const { n } = fixture(t);
  const { id } = await n.chat(P, '透過バグが直った');
  const edit = { op: 'editEntry', id, version: 1, stage: 'found', body: '透過バグの条件だけ分かった' };
  n.command(P, edit);
  assert.throws(() => n.command(P, edit));
  assert.match((await n.chat(P, '前回の続き')).answer, /条件だけ/);
  assert.doesNotMatch((await n.chat(P, '前の会話：透過バグ')).answer, /直った/);
  n.command(P, { op: 'support', id, style: 'plan' });
  assert.throws(() => n.command('別', { op: 'removeEntry', id, version: 2 }));
  n.command(P, { op: 'removeEntry', id, version: 2 });
  assert.equal(n.relationship(P).days.length, 0);
  assert.equal(n.diary(P).length, 0);
  await n.chat(P, 'ゲームを作った');
  n.command(P, { op: 'clear' });
  assert.equal(n.diary(P).length, 0);
});
test('no diary entry for quotes, private, hypothetical, uncertain, assistant or paused text', async (t) => {
  const { n } = fixture(t);
  for (const s of [
    '秘密鍵を作った',
    '昨日はゲームを作った',
    '「ゲームを作った」',
    'これは覚えないで。テストが通った',
    '友人がゲームを作った',
    'ゲームが完成したら',
    'たぶんバグが直った',
    'ゲームを作った？',
    '直ったわけじゃない',
  ])
    await n.chat(P, s);
  n.provider = async () => 'テストが通った';
  await n.chat(P, '相談したい', true);
  n.command(P, { op: 'pauseLearning' });
  await n.chat(P, 'ゲームを作った');
  assert.equal(n.diary(P).length, 0);
});
test('API episode recall requires additional consent and does not replay a shared reply', async (t) => {
  const { n } = fixture(t);
  let body: any;
  n.provider = async (req) => {
    body = JSON.parse(req.input);
    return '返信テスト';
  };
  await n.chat(P, 'セーブ機能で詰まった');
  await n.chat('別', 'セーブ機能の原因が分かった');
  await n.chat(P, 'セーブ機能はどうする？', true);
  assert.equal(body.episodes, undefined);
  await n.chat(P, 'セーブ機能はどうする？', true, true);
  assert.deepEqual(
    body.episodes.map((e: any) => e.body),
    ['セーブ機能で詰まった'],
  );
  await n.chat(P, 'テストが通った', true);
  await n.chat(P, '近況は？', true);
  assert.equal(body.history.length, 1);
  assert.equal(n.diary(P)[0].stage, 'done');
});
test('one greeting per local day, no unsolicited recall in focus, quiet or after a week', async (t) => {
  const f = fixture(t);
  await f.chat('明日はセーブ機能を直す');
  f.advance(13 / 24);
  assert.doesNotMatch(await f.chat('こんばんは'), /セーブ/);
  f.advance(10 / 24);
  f.n.command(P, { op: 'focus', minutes: 30 });
  assert.doesNotMatch(await f.chat('こんにちは'), /セーブ/);
  f.advance(1 / 24);
  assert.match(await f.chat('こんにちは'), /セーブ/);
  assert.doesNotMatch(await f.chat('こんにちは'), /セーブ/);
  f.advance(8);
  assert.doesNotMatch(await f.chat('こんにちは'), /セーブ/);
});
test('recurring issue recalls an actual reported remedy with uncertainty; no transfer to other subjects', async (t) => {
  const f = fixture(t);
  await f.chat('セーブ機能は保存先を変えたら直った');
  f.advance(400);
  assert.doesNotMatch(await f.chat('表示設定で詰まった'), /保存先/);
  assert.match(await f.chat('またセーブ機能で詰まった'), /保存先を変えたら直った.*まだ分からない/);
  assert.match(await f.chat('セーブ機能が直った'), /お疲れ/);
  assert.match(await f.chat('今日のまとめ'), /最初に詰まっていた/);
});
test('a memory question recalls the beginning even after many reports', async (t) => {
  const f = fixture(t);
  await f.chat('試作ゲームを初めて公開した');
  for (let i = 1; i < 8; i++) await f.chat('試作ゲームの改良案' + i + 'を試した');
  const summary = await f.chat('思い出：試作ゲーム');
  assert.match(summary, /初めて公開した/);
  assert.match(summary, /改良案7/);
  assert.equal(summary.split('\n').length, 5);
});
test('episode write rolls back with a failed or superseded API turn', async (t) => {
  const { n } = fixture(t);
  n.provider = async () => {
    n.command(P, { op: 'clear' });
    return 'ok';
  };
  await assert.rejects(n.chat(P, '今日のゲームが完成した', true));
  assert.equal(n.diary(P).length, 0);
});
