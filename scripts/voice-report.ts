// Text markers are diagnostics, not an automatic grade for empathy or personality.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { voiceCases, followupCases } from './voice-cases.ts';
import { rates } from './openai-models.ts';
type Row = {
  model: string;
  round: number;
  topic: string;
  reply: string | null;
  usage: { input: number; output: number; micros: number };
  failed: boolean;
};
function report(path: string, followup = false) {
  const topics = followup ? followupCases : voiceCases;
  const rounds = followup ? 2 : 4;
  const rows: Row[] = readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .map((x) => JSON.parse(x))
    .filter((x) => x.model);
  const ids = new Set();
  for (const r of rows) {
    assert(Object.hasOwn(topics, r.topic) && Number.isInteger(r.round) && r.round >= 0 && r.round < rounds);
    const [a, b] = rates[r.model];
    const { input, output, micros } = r.usage;
    assert.equal(micros, Math.ceil((a * input + b * output) / 1000));
    ids.add(JSON.stringify([r.model, r.topic, r.round]));
  }
  assert.equal(ids.size, rows.length);
  const models = [...new Set(rows.map((r) => r.model))].sort();
  assert(models.length);
  return Object.fromEntries(
    models.map((name) => {
      const subset = rows.filter((r) => r.model === name);
      assert.equal(subset.length, Object.keys(topics).length * rounds);
      const count = (topic: string, pattern: RegExp) =>
        subset.filter((r) => r.topic === topic && pattern.test(r.reply ?? '')).length;
      const first = subset.filter(
        (r) =>
          ['identity', 'choice'].includes(r.topic) &&
          r.reply?.includes(r.round % 2 ? '私' : '僕') &&
          !(r.round % 2 ? /僕|俺/ : /私|俺/).test(r.reply),
      );
      return [
        name,
        {
          requests: subset.length,
          accepted: subset.filter((r) => r.reply).length,
          failed: subset.filter((r) => r.failed).length,
          micros: subset.reduce((s, r) => s + r.usage.micros, 0),
          ...(followup
            ? {
                requestedQuestion: count('ask', /[？?]/),
                restMemo: count('rest', /メモ/),
                empathyQuestion: count('empathy', /[？?]/),
              }
            : {
                firstPersonMatches: first.length,
                tiredMemo: count('tired', /メモ/),
                celebrateQuestion: count('celebrate', /[？?]/),
                listenQuestion: count('listen', /[？?]/),
              }),
          distinct: new Set(subset.map((r) => r.reply).filter(Boolean)).size,
        },
      ];
    }),
  );
}
assert.equal(process.argv.length, 5);
const before = report(process.argv[2]),
  after = report(process.argv[3]),
  followup = report(process.argv[4], true);
assert.deepEqual(Object.keys(before), Object.keys(after));
assert.deepEqual(Object.keys(before), Object.keys(followup));
console.log(JSON.stringify({ before, after, followup }, null, 2));
