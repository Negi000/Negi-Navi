import { cases as basic, nested, verify } from './git-cases.ts';
import { rates } from './openai-models.ts';
import { ValidationBudget } from './validation-budget.ts';

const extra = process.argv.includes('--nested');
const cases = extra ? nested : basic;
const profiles = ['gpt-6.2-sol/low', 'gpt-6.2-sol/medium', 'gpt-6.2-astra/medium', 'gpt-6.3-astra/medium'];
const runs = Array.from({ length: 2 * cases.length }, (_, i) =>
  profiles.map((_, j) => ({
    task: i % cases.length,
    round: Math.floor(i / cases.length),
    profile: profiles[(i + j) % profiles.length],
  })),
).flat();
const live = process.argv.includes('--live');
const key = process.env.OPEN_AI_API_KEY || process.env.OPENAI_API_KEY;
if (process.argv.length !== 2 + Number(live) + Number(extra) || (live && !key))
  throw Error('Expected [--nested] [--live] with key');
const cap = 1024;
const attempts = 3;
const cost = (model: string, input: number, output: number) =>
  Math.ceil((rates[model][0] * input + rates[model][1] * output) / 1000);
const maxInput = 3200;
const max = runs.reduce((s, r) => s + attempts * cost(r.profile.split('/')[0], maxInput, cap), 0);
if (max > 7000000) throw Error('Batch limit');
const budget = new ValidationBudget();
console.error({ max, live, start: budget.status() });
let next = 0;
let stop = false;
async function worker() {
  while (!stop && next < runs.length) {
    const run = runs[next++];
    const item = cases[run.task];
    const [model, effort] = run.profile.split('/');
    const prompt =
      'Return only complete raw .gitignore contents for the repository root. No fences or comments. Git on Linux. ' +
      item.rule;
    let input = prompt;
    const steps = [];
    const start = performance.now();
    for (let i = 0; i < attempts; i++) {
      if (stop) return;
      if (Buffer.byteLength(input) + 512 > maxInput) throw Error('Input limit');
      const id = budget.reserve(model, cost(model, maxInput, cap));
      const res = await fetch('https://api.openai.com/v1/responses', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(60000),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
        body: JSON.stringify({ model, input, store: false, reasoning: { effort }, max_output_tokens: cap }),
      });
      if (!res.ok) throw Error('HTTP ' + res.status);
      const data = (await res.json()) as any;
      const { input_tokens: a, output_tokens: b } = data.usage;
      if (!Number.isSafeInteger(a) || a <= 0 || !Number.isSafeInteger(b) || b < 0) throw Error('usage');
      const micros = cost(model, a, b);
      budget.settle(id, micros);
      const answer = data.output
        .flatMap((x: any) => x.content ?? [])
        .filter((x: any) => x.type === 'output_text')
        .map((x: any) => x.text)
        .join('')
        .trim();
      const completed = data.status === 'completed';
      const error = completed ? verify(item, answer) : 'Output incomplete. Use fewer tokens.';
      steps.push({ input: a, output: b, micros, completed, pass: !error });
      if (!error) break;
      input =
        prompt +
        '\nPrevious attempt:\n' +
        (Buffer.byteLength(answer) <= 1500 ? answer : '(too long)') +
        '\nTest feedback: ' +
        error +
        '\nCorrect the file.';
    }
    console.log(JSON.stringify({ ...run, steps, ms: Math.round(performance.now() - start) }));
  }
}
try {
  if (live)
    await Promise.all(
      Array.from({ length: 4 }, () =>
        worker().catch((e) => {
          stop = true;
          process.exitCode = 1;
          console.error(e.message);
        }),
      ),
    );
} finally {
  console.error({ end: budget.status() });
  budget.close();
}
