// Offline replay. Preserve all failed attempts in cost and latency totals.
import { readFileSync } from 'node:fs';
import { scenarios, challenge, profiles as settings } from './efficiency-cases.ts';
import { rates } from './openai-models.ts';
import assert from 'node:assert/strict';
type Row = {
  id: string;
  model: string;
  effort: string;
  input: number;
  output: number;
  reasoning: number;
  ms: number;
  micros: number;
  pass: boolean;
  completed: boolean;
  answer: string;
};
const files = process.argv.slice(2);
const compact = files.length === 1;
assert(compact || files.length === 2, 'Give base and challenge logs, or compact challenge log');
const profiles = settings.map(([model, effort]) => model + '/' + effort);
const rows = new Map<string, Row>();
const questions = compact ? challenge : [...scenarios, ...challenge];
for (const file of files) {
  for (const line of readFileSync(file, 'utf8').trim().split('\n')) {
    const r = JSON.parse(line);
    if (r.start) assert.equal(r.compact ?? false, compact);
    if (!r.model) continue;
    const q = questions.find((x) => x.id === r.id);
    const profile = r.model + '/' + r.effort;
    assert(q && profiles.includes(profile) && !r.error, 'Missing or unknown result');
    const k = q.id + '/' + profile;
    assert(!rows.has(k));
    for (const n of [r.ms, r.input, r.output, r.reasoning, r.micros])
      assert(Number.isSafeInteger(n) && n >= 0);
    assert(r.reasoning <= r.output && r.output <= (compact ? 384 : q.group === 'short' ? 512 : 1536));
    assert.equal(r.pass, r.completed && q.pass(r.answer));
    const [a, b] = rates[r.model];
    assert.equal(r.micros, Math.ceil((a * r.input + b * r.output) / 1000));
    rows.set(k, r);
  }
}
assert.equal(rows.size, profiles.length * questions.length);
function summary(ids: string[], route: string[], retryIncompleteOnly = false) {
  const totals = {
    cases: ids.length,
    calls: 0,
    passed: 0,
    incomplete: 0,
    input: 0,
    output: 0,
    reasoning: 0,
    micros: 0,
  };
  const times = [];
  for (const id of ids) {
    let elapsed = 0;
    for (const p of route) {
      const r = rows.get(id + '/' + p)!;
      totals.calls++;
      if (!r.completed) totals.incomplete++;
      for (const key of ['input', 'output', 'reasoning', 'micros'] as const) totals[key] += r[key];
      elapsed += r.ms;
      if (r.pass) {
        totals.passed++;
        break;
      }
      if (retryIncompleteOnly && r.completed) break;
    }
    times.push(elapsed);
  }
  times.sort((a, b) => a - b);
  return {
    ...totals,
    medianMs: (times[times.length / 2 - 1] + times[times.length / 2]) / 2,
    microsPerPass: totals.passed ? Math.round(totals.micros / totals.passed) : null,
  };
}
const groups = {
  short: scenarios.filter((s) => s.group === 'short'),
  standard: scenarios.filter((s) => s.group === 'development'),
  challenge,
  release: challenge.filter((s) => s.id.startsWith('release')),
  activity: challenge.filter((s) => s.id.startsWith('activity')),
};
const results = Object.fromEntries(
  Object.entries(groups)
    .filter(([key]) => !compact || (key !== 'short' && key !== 'standard'))
    .map(([group, items]) => {
      const ids = items.map((x) => x.id);
      const routes = profiles.map((p) => [p]);
      // This comparison assumes that an external checker can reject an incorrect answer.
      if (group !== 'short')
        for (const first of ['gpt-6-luna/medium', 'gpt-6.2-sol/low', 'gpt-6.3-astra/low'])
          routes.push([first, 'gpt-6.3-astra/medium']);
      const entries = Object.fromEntries(routes.map((route) => [route.join(' -> '), summary(ids, route)]));
      for (const route of routes.filter((r) => r.length > 1))
        entries[route.join(' -> incomplete only -> ')] = summary(ids, route, true);
      return [group, entries];
    }),
);
console.log(
  JSON.stringify(
    {
      currency: 'micro USD',
      outputLimits: compact ? { development: 384 } : { short: 512, development: 1536 },
      calls: rows.size,
      totalMicros: [...rows.values()].reduce((s, r) => s + r.micros, 0),
      results,
    },
    null,
    2,
  ),
);
