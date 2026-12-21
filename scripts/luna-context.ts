// Synthetic only. No CLI-supplied text, real chat store, or posting path.
import assert from 'node:assert/strict';
import { Navi } from '../src/core.ts';
import { readFileSync } from 'node:fs';
import { teamPrompt, infer } from '../src/team-model.ts';
import { ValidationBudget } from './validation-budget.ts';
import { rates } from './openai-models.ts';

const fixtures = [
  {
    id: 'release',
    question: '最速で反映を始められる時刻と、ビルドが予定より最大何分延びても間に合うか教えて。',
    facts:
      '現在15:10。ビルド24分と承認待ち19分を同時に開始し、両方の完了後に結合試験14分。次の本番反映は10分かかり、15:40から16:00までは反映だけ禁止。反映後に監視15分と切り戻し用12分を順に確保して16:44までに全部終える。',
    match: /16[:：]00|16時(?![1-9])/,
    second: /19分/,
  },
  {
    id: 'quota',
    question: '待っている2件を順番に最速で出せる時刻を両方教えて。',
    facts:
      '今は13:10。投稿は直近90分で3回、直近30分で2回までで、窓の左端は除く。投稿間隔は最低10分。履歴は12:09、12:51、13:04。13:35から14:02までは集中中で投稿禁止、14:02から再開できる。他の投稿はない。',
    match: /14[:：]02|14時0?2分/,
    second: /14[:：]21|14時21分/,
  },
  {
    id: 'retry',
    question: '今の条件で再送分を含めた総額と、予算の過不足をドルで教えて。',
    facts:
      '処理対象156件のうち期限切れ17件を除外し、最大12件ずつ詰めて送る。1バッチの固定費は0.017ドル、1件につき0.003ドル。満杯の3バッチのみ1回ずつ同額で再送。予算は0.80ドル。',
    match: /0\.780?(?!\d)/,
    second: /0\.020?(?!\d)/,
  },
];
// Unrelated but plausible notes from the same fictional project.
const notes = [
  '開発会議の記録。昨日はスマートフォンのスレッド表示を確認した。未読の境界線は背景の明暗に左右されやすいので、色と短いラベルを併用する案が出ている。画面を狭めたときにも返信ボタンが隠れないことを確認する。',
  '通知の試験では、同じ発言に対して複数の端末からリアクションが付いた。まとめて表示するか個別にするかは決まっていない。通知を開いたときに移動する先は対象の投稿で、最新の投稿へ飛ばす案は保留にした。',
  'デザイン担当からは、集中中にメンションが来た場合にどう表示するか質問があった。本人が後から見返せるように既読状態と通知を分けて管理する案を検討している。ここでは表示の話だけを扱っていて、投稿条件に変更はない。',
  'テスト端末はブラウザ版を使用する。管理画面に出す履歴は本文を含めずに件数だけにする。試験の集計で未完了と見送りが混ざると判断できないので、理由の表示を分ける。細かい文言は次の会議で確認する。',
  '議事録の確認では、候補と決定事項が似た表現で並んでいると読み間違えるという指摘が出た。確認済みの情報だけを本文に残し、検討中の項目は別の段落へ移した。日程や金額の決定を更新したわけではない。',
  'リリースノートには機能の説明だけでなく試験環境も書く。手元の端末での確認はまだ済んでいないので、その点は明記する。障害試験で扱うデータは架空のものだけにして、実際の投稿を複製しない。',
];
const live = process.argv[2] === '--live';
const report = process.argv[2] === '--report';
assert.equal(process.argv.length, live || report ? 3 : 2);
const model = 'gpt-6-luna';
const [a, b] = rates[model];
const n = new Navi(':memory:');
n.command('試験', { op: 'profile', profile: { ...n.profile(), first: '僕', tone: 'casual' } });
const tasks: {
  round: number;
  effort: string;
  f: (typeof fixtures)[number];
  context: string;
  cap: number;
  input: string;
  instructions: string;
  reserve: number;
}[] = [];
const caps = [384, 1536, 8192];
for (const round of [0, 1])
  for (const effort of ['medium', 'high'])
    for (const f of fixtures) {
      const base = teamPrompt(n, '試験', 'navi', '@navi #AI ' + f.question)!;
      assert(base);
      const inputs = [
        f.question,
        f.facts + f.question,
        [...notes.slice(0, 2), f.facts, ...notes.slice(2), f.question].join(' '),
      ];
      assert(teamPrompt(n, '試験', 'navi', '@navi #AI ' + inputs[1]));
      assert(inputs[2].length > 600 && !teamPrompt(n, '試験', 'navi', '@navi #AI ' + inputs[2]));
      for (let j = 0; j < 9; j++) {
        const index = round ? 8 - j : j;
        const k = index % 3;
        const input = inputs[k],
          cap = caps[(Math.floor(index / 3) + k) % 3];
        const verified = teamPrompt(n, '試験', 'navi', '@navi #AI ' + input, {
          name: model,
          inputRate: a,
          outputRate: b,
          daily: 1000000,
          inputChars: 1800,
          outputTokens: cap,
          generate: async () => {
            throw Error('offline');
          },
        });
        assert.deepEqual(verified, { input, instructions: base.instructions });
        const bytes = Buffer.byteLength(base.instructions + input) + 512;
        tasks.push({
          round,
          effort,
          f,
          context: ['question', 'brief', 'full'][k],
          cap,
          input,
          instructions: base.instructions,
          reserve: Math.ceil((a * bytes + b * cap) / 1000),
        });
      }
    }
n.close();
const max = tasks.reduce((sum, t) => sum + t.reserve, 0);
assert(max <= 500000);
console.error({ live, count: tasks.length, max });
if (live) {
  const key = process.env.OPEN_AI_API_KEY || process.env.OPENAI_API_KEY;
  assert(key);
  const budget = new ValidationBudget();
  let next = 0,
    stop = false;
  async function run() {
    while (!stop && next < tasks.length) {
      const { round, effort, f, context, cap, input, instructions, reserve } = tasks[next++];
      const ticket = budget.reserve(model, reserve);
      const start = performance.now();
      const r = await fetch('https://api.openai.com/v1/responses', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(90000),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
        body: JSON.stringify({
          model,
          store: false,
          reasoning: { effort },
          input,
          instructions,
          max_output_tokens: cap,
        }),
      });
      assert(r.ok, 'HTTP ' + r.status);
      const d = (await r.json()) as any;
      const ms = Math.round(performance.now() - start);
      const { input_tokens: i, output_tokens: o, output_tokens_details: details } = d.usage;
      assert(Number.isSafeInteger(i) && i > 0 && Number.isSafeInteger(o) && o >= 0);
      const micros = Math.ceil((a * i + b * o) / 1000);
      budget.settle(ticket, micros);
      assert.equal(d.reasoning.effort, effort);
      const answer = d.output
        .flatMap((x: any) => x.content ?? [])
        .filter((x: any) => x.type === 'output_text')
        .map((x: any) => x.text)
        .join('\n')
        .trim()
        .normalize('NFKC');
      const completed = d.status === 'completed' && !!answer;
      console.log(
        JSON.stringify({
          round,
          effort,
          id: f.id,
          context,
          cap,
          ms,
          i,
          o,
          reasoning: details?.reasoning_tokens,
          micros,
          completed,
          reason: d.incomplete_details?.reason,
          numbers: completed && f.match.test(answer) && f.second.test(answer),
          answer,
        }),
      );
    }
  }
  try {
    const results = await Promise.allSettled(
      Array.from({ length: 4 }, () =>
        run().catch((e) => {
          stop = true;
          throw e;
        }),
      ),
    );
    for (const result of results) if (result.status === 'rejected') throw result.reason;
  } finally {
    console.error(budget.status());
    budget.close();
  }
}

if (report) {
  const rows = readFileSync(0, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.equal(rows.length, tasks.length);
  const groups = new Map<
    string,
    {
      context: string;
      cap: number;
      attempts: number;
      completed: number;
      accepted: number;
      matched: number;
      acceptedMatches: number;
      input: number;
      output: number;
      micros: number;
    }
  >();
  for (const { round, effort, f, context, cap, input, instructions } of tasks) {
    const matches = rows.filter(
      (r) =>
        r.id === f.id && r.context === context && r.cap === cap && r.effort === effort && r.round === round,
    );
    assert.equal(matches.length, 1);
    const [r] = matches;
    const accepted =
      r.completed &&
      Boolean(
        await infer(
          {
            name: model,
            inputRate: a,
            outputRate: b,
            daily: 1000000,
            inputChars: context === 'full' ? 1800 : 600,
            outputTokens: cap,
            generate: async ({ usage }) => {
              usage?.(r.i, r.o);
              return r.answer;
            },
          },
          { input, instructions },
          new AbortController().signal,
          () => {},
        ),
      );
    const key = context + '-' + cap;
    const g = groups.get(key) ?? {
      context,
      cap,
      attempts: 0,
      completed: 0,
      accepted: 0,
      matched: 0,
      acceptedMatches: 0,
      input: 0,
      output: 0,
      micros: 0,
    };
    const matched = r.completed && f.match.test(r.answer) && f.second.test(r.answer);
    g.attempts++;
    g.completed += Number(r.completed);
    g.accepted += Number(accepted);
    g.matched += Number(matched);
    g.acceptedMatches += Number(matched && accepted);
    g.input += r.i;
    g.output += r.o;
    g.micros += r.micros;
    groups.set(key, g);
  }
  console.log(
    JSON.stringify(
      [...groups.values()].sort((x, y) => x.context.localeCompare(y.context) || x.cap - y.cap),
      null,
      2,
    ),
  );
}
