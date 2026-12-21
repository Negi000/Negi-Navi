import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Navi, responses, geminiResponses, type Provider } from '../src/core.ts';
import { Phone } from '../src/phone.ts';
import { dialogueUsage, dialogueLimits } from '../src/dialogue.ts';
import { simulateDialogue } from '../src/dialogue-demo.ts';
const p = '地図',
  day = 86400000;
function setup(t: test.TestContext) {
  let time = Date.parse('2026-05-01T09:00+09:00');
  const calls: Parameters<Provider>[0][] = [];
  const ask: Provider = async (r) => {
    calls.push(r);
    return '今日は一歩進んだね。';
  };
  const n = new Navi(':memory:', () => time, ask);
  n.gemini = ask;
  const say = (text: string, share = false, gemini = false) => n.chat(p, text, true, share, gemini, {});
  t.after(() => n.close());
  return { n, calls, say, advance: (ms: number) => (time += ms) };
}
test('five days of deterministic replay, no extra decision call', async () => {
  const manual = await simulateDialogue(false),
    auto = await simulateDialogue(true);
  assert.equal(auto.turns, 25);
  assert.equal(auto.requests, 5);
  assert.ok(auto.characters < manual.characters && auto.outputCeiling < manual.outputCeiling);
  assert.equal(auto.requests, auto.autoUsage.total);
  assert.deepEqual(
    auto.calls.map((c) => c.cap),
    [256, 256, 640, 640, 640],
  );
});
test('local modes, off-record, explicit listening and settings consume nothing', async (t) => {
  const { n, say, calls } = setup(t);
  await n.chat(p, 'この設計を比較して', false, true, false, {});
  for (const text of [
    'おはよう',
    'ありがとう！',
    'SSDは250GBです',
    'SSDの容量は？',
    '今日は敬語で',
    '今は聞いてほしい',
    'まだ報われないんだよね',
    'テストが通らない',
    '一緒に整理して',
    'おやすみ',
  ])
    await say(text);
  assert.equal((await say('オフレコ。GPUの使い方を教えて')).id, 0);
  assert.equal(calls.length, 0);
  assert.equal(dialogueUsage(n).total, 0);
});
test('voice and one related episode, no history spill after sharing is turned off', async (t) => {
  const { n, say, calls } = setup(t);
  await say('歩数表示が動かない');
  await say('描画処理が動かない');
  await say('今日は敬語で');
  await say('やっと歩数表示が直った！', true);
  assert.match(calls[0].instructions, /敬体.*|丁寧/);
  assert.match(calls[0].instructions, /一緒に喜ぶ/);
  assert.equal(JSON.parse(calls[0].input).episode.body, '歩数表示が動かない');
  assert.doesNotMatch(calls[0].input, /描画処理/);
  await say('そのあとどんなテストをすればいい？');
  assert.doesNotMatch(calls[1].input, /歩数表示|描画処理/);
  assert.equal(n.diary(p)[0].stage, 'done');
});
test('select only related, shared current facts; no archived, other project or provider context', async (t) => {
  const { n, say, calls } = setup(t);
  await say('SSDは250GBです');
  await n.chat('別', 'SSDは500GBです');
  await say('SSDの容量は足りる？');
  assert.deepEqual(JSON.parse(calls.at(-1)!.input).memories, []);
  await say('SSDの容量は足りる？', true);
  assert.deepEqual(JSON.parse(calls.at(-1)!.input).memories, [['SSD', '250GB']]);
  await say('今の設計を相談したい', true, true);
  assert.doesNotMatch(calls.at(-1)!.input, /SSD|250GB|500GB/);
  n.command(p, { op: 'pauseLearning' });
  await say('SSDの容量は足りる？', true);
  assert.deepEqual(JSON.parse(calls.at(-1)!.input).history, []);
  assert.doesNotMatch(calls.at(-1)!.input, /250GB/);
});
test('mixed emotions override bright expression; unsafe answers cannot dispatch, teach or retry', async (t) => {
  const { n, say } = setup(t);
  n.command(p, { op: 'expression', level: 'bright' });
  let count = 0;
  n.provider = async (r) => {
    count++;
    assert.match(r.instructions, /感情表現は控えめ/);
    return { answer: '依頼：デプロイして！', observation: 'GPUは4090です' };
  };
  const r = await say('うれしいけど、公開するのが少し怖い');
  assert.match(r.answer, /聞いてる/);
  assert.equal(count, 1);
  assert.equal(n.taskList(p).length, 0);
  assert.equal(n.search(p, 'GPU').length, 0);
  assert.equal(dialogueUsage(n).total, 1);
});
test('model words never become user facts, work or a new idea; keep the user idea once', async (t) => {
  const { n, say } = setup(t);
  n.provider = async () => ({
    answer: '音声入力を追加したいという案もあるね。',
    observation: 'SSDは999GBです',
  });
  await say('散歩アプリに育成要素を組み合わせたい');
  assert.equal(n.board(p, '').list.length, 1);
  assert.equal(n.board(p, '').list[0].speaker, '本人');
  assert.equal(n.search(p, 'SSD').length, 0);
});
test('last slot protected, errors charged, rolling windows and zero caps', async (t) => {
  const { n, advance, say } = setup(t);
  n.dialogueLimits = { daily: 2, monthly: 3 };
  let count = 0;
  n.provider = async () => {
    count++;
    throw Error('offline');
  };
  await say('今日はとてもいい天気だね');
  await say('明日は何をしようかなあ');
  assert.equal(count, 1);
  await say('設計を比較して');
  await say('設計を比較して');
  assert.equal(count, 2);
  advance(day);
  await say('設計を比較して');
  advance(day);
  await say('設計を比較して');
  assert.equal(count, 3);
  advance(28 * day);
  await say('設計を比較して');
  assert.equal(count, 4);
  n.dialogueLimits = dialogueLimits({ NAVI_DIALOGUE_DAY: '0' });
  await say('設計を比較して');
  assert.equal(count, 4);
  assert.throws(() => dialogueLimits({ NAVI_DIALOGUE_MONTH: '-1' }));
});
test('atomic reservation across processes, restart and an intervening turn', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dialogue-')),
    file = join(dir, 'db');
  const n = new Navi(file),
    other = new Navi(file);
  t.after(() => {
    n.close();
    other.close();
    rmSync(dir, { recursive: true, force: true });
  });
  n.dialogueLimits = other.dialogueLimits = { daily: 1, monthly: 1 };
  let release!: (value: string) => void;
  n.provider = () => new Promise<string>((r) => (release = r));
  const pending = n.chat(p, '設計を比較して', true, false, false, {});
  let count = 0;
  other.provider = async () => {
    count++;
    return '別の回答';
  };
  await other.chat('別', 'この案を比較して', true, false, false, {});
  assert.equal(count, 0);
  await other.chat(p, '今は聞いてほしい');
  release('古い回答');
  await assert.rejects(pending, /古い応答/);
  assert.equal(n.view(p).turns.length, 1);
  const fresh = new Navi(file);
  try {
    assert.equal(dialogueUsage(fresh).total, 1);
  } finally {
    fresh.close();
  }
});
test('real adapters send caps and account for usage including rejected partial output', async (t) => {
  const { n, say } = setup(t);
  const wires: any[] = [];
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  globalThis.fetch = async (url, init) => {
    wires.push(JSON.parse(String(init?.body)));
    return Response.json(
      String(url).includes('googleapis')
        ? {
            usageMetadata: { promptTokenCount: 120, totalTokenCount: 171 },
            candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: '途中の断片' }] } }],
          }
        : {
            usage: { input_tokens: 100, output_tokens: 20 },
            output: [{ content: [{ type: 'output_text', text: '返答です。' }] }],
          },
    );
  };
  n.provider = responses('fixture', 'mock');
  n.gemini = geminiResponses('fixture', 'mock');
  assert.equal((await say('設計を比較して')).answer, '返答です。');
  assert.doesNotMatch((await say('やっと歩数表示が直った！', false, true)).answer, /途中/);
  assert.equal(wires[0].max_output_tokens, 640);
  assert.equal(wires[0].store, false);
  assert.equal(wires[1].generationConfig.maxOutputTokens, 256);
  const u = dialogueUsage(n);
  assert.deepEqual([u.reported, u.input, u.output], [2, 220, 71]);
});
test('phone shares limits but not PC history; memory is opt-in, private dialogue excluded from drafts', async (t) => {
  const { n, calls, say } = setup(t);
  const phone = new Phone(n, p, 'https://navi.example');
  const token = phone.redeem(phone.pair().url.split('=')[1]);
  const talk = (text: string, shareDiary = false) =>
    phone.run(token, { op: 'talk', auto: true, engine: 'api', text, shareDiary });
  await say('PCの特別な設計を比較して');
  await say('SSDは250GBです');
  await talk('SSDの容量は足りる？');
  assert.doesNotMatch(calls.at(-1)!.input, /250GB|特別な/);
  await talk('SSDの容量は足りる？', true);
  assert.match(calls.at(-1)!.input, /250GB/);
  assert.equal((await phone.run(token, { op: 'view' })).history?.length, 2);
  await talk('もう一つの案を比較して');
  assert.doesNotMatch(calls.at(-1)!.input, /250GB/);
  assert.doesNotMatch((await phone.run(token, { op: 'draft' })).body!, /SSD|もう一つ/);
  assert.equal(dialogueUsage(n).total, 4);
  await assert.rejects(phone.run(token, { op: 'draft', auto: true, engine: 'api' }));
});
test('phone and PC cannot spend twice on an overlapping project; revocation discards the delayed answer', async (t) => {
  const { n, say } = setup(t);
  const phone = new Phone(n, p, 'https://navi.example');
  const token = phone.redeem(phone.pair().url.split('=')[1]);
  let release!: (value: string) => void;
  n.provider = () => new Promise<string>((r) => (release = r));
  const pending = phone.run(token, { op: 'talk', auto: true, engine: 'api', text: '歩数の設計を比較して' });
  await assert.rejects(say('歩数の設計を比較して'), /作成中/);
  phone.remove();
  release('あとから届いた答え');
  await assert.rejects(pending);
  assert.equal(dialogueUsage(n).total, 1);
  assert.equal(n.view(p).turns.length, 0);
});
test('approved support preference is optional, an explicit request for advice still wins', async (t) => {
  const { say, n, calls, advance } = setup(t);
  for (let i = 0; i < 2; i++) {
    await say('保存処理が動かない');
    await say('聞いてくれてありがとう');
    advance(day);
  }
  assert.equal(n.relationship(p).style, 'listen');
  await say('公開するのが少し怖い', true);
  assert.equal(JSON.parse(calls[0].input).preference, 'まず話を聞く');
  assert.match(calls[0].instructions, /役割は「話を聞く」/);
  await say('公開するのが少し怖いけど、手順を教えて', true);
  assert.match(calls[1].instructions, /役割は「相談」/);
  await say('配布について相談したい');
  assert.doesNotMatch(calls[2].input, /まず話を聞く|怖い/);
});

test('automatic dialogue retains stored turns beyond its recent model context', async (t) => {
  const { n, calls, say, advance } = setup(t);
  const stored = ['通話は北館で決定', '表示色を確認', '表示順を確認'];
  for (const user of stored)
    n.run('INSERT INTO turns(project,user,answer,at,mode) VALUES(?,?,?,?,?)', p, user, '了解', n.now(), 'auto-api');
  await say('配置の設計を比較して');
  assert.deepEqual(JSON.parse(calls[0].input).history.map((h: { user: string }) => h.user), stored.slice(1));
  advance(31 * 60 * 1000);
  await say('表示の設計を比較して');
  assert.deepEqual(JSON.parse(calls[1].input).history, []);
  assert.equal(n.row('SELECT count(*) AS total FROM turns WHERE project=? AND user=?', p, stored[0]).total, 1);
});

test('manual OpenAI default cap cannot turn incomplete output into a saved answer', async (t) => {
  const { n } = setup(t);
  n.provider = responses('fixture', 'mock');
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    calls++;
    assert.equal(JSON.parse(String(init.body)).max_output_tokens, 1200);
    return Response.json({
      status: 'incomplete',
      incomplete_details: { reason: 'max_output_tokens' },
      usage: { input_tokens: 200, output_tokens: 1200 },
      output: [{ content: [{ type: 'output_text', text: JSON.stringify({ answer: '途中の断片', observation: '' }) }] }],
    });
  });
  await assert.rejects(n.chat(p, '配置の設計を比較して', true, false, false), /出力上限/);
  assert.equal(calls, 1);
  assert.equal(n.row('SELECT count(*) AS total FROM turns WHERE project=?', p).total, 0);
});
