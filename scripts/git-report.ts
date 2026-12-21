import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { rates } from './openai-models.ts';
import { cases, nested } from './git-cases.ts';

type Run = {
  task: number;
  round: number;
  profile: string;
  ms: number;
  steps: { pass: boolean; completed: boolean; micros: number; input: number; output: number }[];
};
function summarize(path: string, count: number) {
  const rows: Run[] = readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .map((x) => JSON.parse(x));
  assert.equal(rows.length, count * 2 * 4);
  const profiles = ['gpt-6.2-sol/low', 'gpt-6.2-sol/medium', 'gpt-6.2-astra/medium', 'gpt-6.3-astra/medium'];
  return Object.fromEntries(
    profiles.map((profile) => {
      const [a, b] = rates[profile.split('/')[0]];
      const group = rows.filter((x) => x.profile === profile);
      const ids = new Set();
      const times = [];
      let calls = 0,
        first = 0,
        passed = 0,
        micros = 0,
        input = 0,
        output = 0;
      assert.equal(group.length, count * 2);
      for (const r of group) {
        assert(Number.isInteger(r.task) && r.task >= 0 && r.task < count && [0, 1].includes(r.round));
        ids.add([r.task, r.round].join('/'));
        assert(Number.isSafeInteger(r.ms) && r.ms >= 0);
        times.push(r.ms);
        assert(r.steps.length >= 1 && r.steps.length <= 3);
        assert(r.steps.length === 3 || r.steps.at(-1)?.pass);
        first += Number(r.steps[0].pass);
        for (const s of r.steps) {
          assert(typeof s.pass === 'boolean' && (!s.pass || (s.completed && s === r.steps.at(-1))));
          assert(
            Number.isSafeInteger(s.input) && s.input > 0 && Number.isSafeInteger(s.output) && s.output >= 0,
          );
          assert.equal(s.micros, Math.ceil((a * s.input + b * s.output) / 1000));
          input += s.input;
          output += s.output;
          calls++;
          micros += s.micros;
          passed += Number(s.pass);
        }
      }
      assert.equal(ids.size, group.length);
      times.sort((x, y) => x - y);
      return [
        profile,
        {
          tasks: group.length,
          first,
          passed,
          calls,
          input,
          output,
          micros,
          microsPerTask: micros / group.length,
          microsPerPass: passed ? micros / passed : null,
          medianMs: (times[count - 1] + times[count]) / 2,
        },
      ];
    }),
  );
}
assert.equal(process.argv.length, 4, 'Expected basic and nested JSONL logs');
console.log(
  JSON.stringify(
    { basic: summarize(process.argv[2], cases.length), nested: summarize(process.argv[3], nested.length) },
    null,
    2,
  ),
);
