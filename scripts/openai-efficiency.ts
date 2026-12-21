import { ValidationBudget } from './validation-budget.ts';
import { rates } from './openai-models.ts';
import { scenarios, challenge, profiles } from './efficiency-cases.ts';
const instructions =
  'あなたは開発チームのナビ。日本語で簡潔に。指定された出力形式を守り、説明を求められなければ結論だけを返す。';
const extra = process.argv.includes('--challenge');
const compact = process.argv.includes('--compact');
const tasks = (extra ? challenge : scenarios).flatMap((item, i) =>
  profiles.map((_, j) => {
    const [model, effort] = profiles[(i + j) % profiles.length];
    const [a, b] = rates[model];
    const cap = compact ? 384 : item.group === 'short' ? 512 : 1536;
    const price = (input: number, output: number) => Math.ceil((a * input + b * output) / 1000);
    const reserve = price(Buffer.byteLength(instructions + item.input) + 512, cap);
    return { item, model, effort, cap, price, reserve };
  }),
);
const key = process.env.OPEN_AI_API_KEY || process.env.OPENAI_API_KEY;
const live = process.argv.includes('--live');
if (process.argv.length > 2 + Number(live) + Number(extra) + Number(compact) || (live && !key))
  throw Error('Expected [--challenge] [--compact] [--live] and a key for live runs');
const budget = new ValidationBudget();
const max = tasks.reduce((s, t) => s + t.reserve, 0);
if (max > 6000000) throw Error('Batch limit');
console.log(
  JSON.stringify({
    live,
    compact,
    max,
    count: tasks.length,
    start: budget.status(),
  }),
);
let next = 0;
const stopped = new Set<string>();
async function run() {
  while (next < tasks.length) {
    const { item, model, effort, cap, price, reserve } = tasks[next++];
    const profile = model + '/' + effort;
    if (stopped.has(profile)) continue;
    const id = budget.reserve(model, reserve);
    const t = performance.now();
    let row;
    try {
      const res = await fetch('https://api.openai.com/v1/responses', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(60000),
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + key,
        },
        body: JSON.stringify({
          model,
          reasoning: { effort },
          instructions,
          input: item.input,
          store: false,
          max_output_tokens: cap,
        }),
      });
      if (!res.ok) throw Error();
      const data = (await res.json()) as any;
      const { input_tokens: input, output_tokens: output, output_tokens_details: details } = data.usage;
      const reasoning = details?.reasoning_tokens;
      if (!Number.isSafeInteger(input) || input <= 0 || !Number.isSafeInteger(output) || output < 0)
        throw Error();
      const micros = price(input, output);
      budget.settle(id, micros);
      const answer = data.output
        .flatMap((x: any) => x.content ?? [])
        .filter((x: any) => x.type === 'output_text')
        .map((x: any) => x.text)
        .join('')
        .trim();
      row = {
        input,
        output,
        reasoning,
        micros,
        completed: data.status === 'completed',
        pass: data.status === 'completed' && item.pass(answer),
        answer,
      };
    } catch {
      stopped.add(profile);
      row = { error: true };
    }
    console.log(
      JSON.stringify({
        id: item.id,
        group: item.group,
        model,
        effort,
        ms: Math.round(performance.now() - t),
        ...row,
      }),
    );
  }
}
try {
  if (live) {
    const results = await Promise.allSettled(Array.from({ length: 4 }, run));
    if (stopped.size || results.some((r) => r.status === 'rejected')) process.exitCode = 1;
  }
  console.log(JSON.stringify({ end: budget.status() }));
} finally {
  budget.close();
}
