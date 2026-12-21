// Temporary SQLite only. --live uses a fixed synthetic selection and the shared validation budget.
import { ValidationBudget } from './validation-budget.ts';
import { teamModel, infer } from '../src/team-model.ts';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { DatabaseSync } from 'node:sqlite';
import { Navi } from '../src/core.ts';
import { reviewQuotes } from '../src/quote-review.ts';
import { rates } from './openai-models.ts';

if (!process.argv[2]) throw Error('Pass a trusted Teams checkout');
const { Participants } = await import(
  pathToFileURL(resolve(process.argv[2], 'src/server/participants/store.ts')).href
);
const folder = mkdtempSync(join(tmpdir(), 'negi-quote-'));
const file = join(folder, 'participants.sqlite');
const db = new Participants(file);
const maintenance = new DatabaseSync(file);
const n = new Navi(':memory:');
const project = 'demo',
  agent = 'navi',
  channel = 'ideas';
let i = 0;
const call = (key: string, op: string, fields: object = {}) =>
  db.handle(key, { project, op, version: 1, ...fields });
const change = (key: string, op: string, fields: object = {}) =>
  call(key, op, { requestId: 'test' + ++i, ...fields });
const joinAgent = (name: string) => {
  const token = db.invite({
    project,
    agent: name,
    access: 'speak',
    capabilities: [],
    expiresAt: Date.now() + 3600000,
  });
  return { token, epoch: change(token, 'accept').epoch };
};
async function main() {
  const { token, epoch } = joinAgent(agent);
  const a = joinAgent('muse'),
    b = joinAgent('dots');
  const post = (author: string, text: string, thread?: number) => {
    const seq = change(author, 'post', { channel, text, thread }).seq;
    const permit = () => change(author, 'quotePermit', { channel, text, seq, recipient: agent });
    permit();
    return { seq, text, permit };
  };
  const root = post(a.token, '企画「こがね」の集合は中庭です。');
  const second = post(b.token, '訂正です。集合は図書室に変更します。', root.seq);
  const extra = post(a.token, '持ち物は筆記用具です。', root.seq);
  const seqs = [root.seq, second.seq];
  const name = 'gpt-6-luna';
  const [inputRate, outputRate] = rates[name];
  const model = {
    name,
    inputRate,
    outputRate,
    daily: 100000,
    generate: async () => {
      throw Error('network disabled');
    },
  };
  const open = (ids = seqs, signal = new AbortController().signal) =>
    reviewQuotes(
      n,
      '試験',
      { project, agent, epoch, channel, seqs: ids, question: '集合場所はどこですか？' },
      async (channel, seqs) => call(token, 'quotePreview', { channel, seqs }),
      model,
      signal,
    );
  const revoke = () => change(b.token, 'quoteRevoke', { seq: second.seq, recipient: agent });
  let reserved = 0,
    calls = 0;
  const reserve = async (amount: number) => {
    assert(reserved + amount <= model.daily);
    reserved += amount;
  };
  const draft = async (input: string) => {
    calls++;
    const texts = JSON.parse(input).quotes;
    return texts.includes(second.text)
      ? '変更後の集合場所は図書室です。'
      : '引用で確認できる集合場所は中庭です。';
  };
  if (process.argv[3] === '--live') {
    const api = teamModel({
      NAVI_T1_MODEL: name,
      NAVI_T1_INPUT_RATE: String(inputRate),
      NAVI_T1_OUTPUT_RATE: String(outputRate),
      NAVI_T1_DAILY_MICROS: '100000',
      OPENAI_API_KEY: process.env.OPEN_AI_API_KEY || process.env.OPENAI_API_KEY,
    })!;
    const check = await open();
    const { instructions, input } = check.preview;
    assert.deepEqual(JSON.parse(input), {
      quotes: [root.text, second.text],
      question: '集合場所はどこですか？',
    });
    const budget = new ValidationBudget();
    let id = '';
    try {
      const reply = await check.simulate(
        true,
        async (amount) => {
          assert(amount <= 10000);
          id = budget.reserve(name, amount);
        },
        async (body, signal) => {
          assert.equal(body, input);
          const result = await infer(api, { input, instructions }, signal, (i, o, micros) => {
            budget.settle(id, micros);
            console.log(JSON.stringify({ name, i, o, micros }));
          });
          assert(result);
          return result;
        },
      );
      console.log(JSON.stringify({ reply, budget: budget.status() }));
      assert.match(reply, /図書室/);
      assert.doesNotMatch(reply, /筆記用具/);
    } finally {
      budget.close();
    }
    return;
  }
  if (process.argv[3] === '--interactive') {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      console.log('架空の投稿で確認します。外部送信、課金、投稿は行いません。');
      for (const row of [root, second, extra]) console.log(row.seq, row.text);
      const ids = (await rl.question('親投稿から順に引用番号を空白区切りで選択してください。 '))
        .trim()
        .split(/\s+/)
        .map(Number);
      const review = await open(ids);
      const { project, channel, agent, pricing, instructions, input, expiresAt } = review.preview;
      console.log('\n引用の確認（シミュレーション）');
      console.log([project, channel, agent].join(' / '));
      console.log('送信先の例', pricing.provider, pricing.name, '　予約上限', pricing.run, 'µUSD');
      console.log('確認期限', new Date(expiresAt).toISOString());
      console.log('\nモデルへの指示\n' + instructions);
      console.log('\n引用と質問の全文\n' + input + '\n');
      if (review.preview.omitted.corrections) {
        console.log('未選択の訂正候補があります。選び直してください。');
        return;
      }
      if ((await rl.question('この内容で模擬下書きを作りますか？ [yes/N] ')) === 'yes')
        console.log(await review.simulate(true, reserve, draft));
      else console.log('下書きを作らずに終了しました。');
    } finally {
      rl.close();
    }
    return;
  }
  const first = await open();
  assert(!/筆記用具|muse|dots|demo/.test(first.preview.input));
  assert.deepEqual(JSON.parse(first.preview.input).quotes, [root.text, second.text]);
  const cancelled = await open();
  await assert.rejects(cancelled.simulate(false, reserve, draft));
  await assert.rejects(cancelled.simulate(true, reserve, draft));
  const cost = first.preview.pricing.run;
  assert.equal(reserved, 0);
  assert.equal(await first.simulate(true, reserve, draft), '変更後の集合場所は図書室です。');
  await assert.rejects(first.simulate(true, reserve, draft));
  assert.equal(reserved, cost);
  const before = await open();
  revoke();
  second.permit();
  await assert.rejects(before.simulate(true, reserve, draft));
  assert.equal(reserved, cost);
  const pending = await open();
  await assert.rejects(
    pending.simulate(
      true,
      async (amount) => {
        await reserve(amount);
        revoke();
      },
      draft,
    ),
  );
  assert.equal(calls, 1);
  second.permit();
  const inflight = await open();
  await assert.rejects(
    inflight.simulate(true, reserve, async () => {
      revoke();
      return '破棄する下書き';
    }),
  );
  second.permit();
  const edited = await open();
  maintenance.prepare('UPDATE chatMessages SET text=? WHERE seq=?').run('集合は教室です。', second.seq);
  maintenance.prepare('UPDATE chatMessages SET text=? WHERE seq=?').run(second.text, second.seq);
  await assert.rejects(edited.simulate(true, reserve, draft));
  second.permit();
  const deleted = await open();
  maintenance.prepare('DELETE FROM chatMessages WHERE seq=?').run(second.seq);
  await assert.rejects(deleted.simulate(true, reserve, draft));
  const blocked = post(a.token, '返信不要', root.seq);
  await assert.rejects(open([root.seq, blocked.seq]));
  const other = post(a.token, '別のスレッド');
  await assert.rejects(open([root.seq, other.seq]));
  const lost = await open([root.seq]);
  db.revoke(project, 'muse');
  await assert.rejects(lost.simulate(true, reserve, draft));
  assert.equal(calls, 1);
  console.log(
    'Quote selection, one-shot confirmation, regrant, revocation, edit, delete, exclusions and author removal passed.',
  );
}
try {
  await main();
} finally {
  maintenance.close();
  db.close();
  n.close();
  rmSync(folder, { recursive: true, force: true });
}
