// Read one complete JSONL batch from stdin. Never emit conversation text.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const rows = readFileSync(0, 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line));
const ids = [...new Set(rows.map((r) => r.id))].sort();
const ops = ids.includes('quota');
assert.deepEqual(
  ids,
  ops
    ? ['quota', 'replay', 'rollout']
    : ['ambiguity', 'budget', 'correction', 'delivery', 'listen', 'release', 'timing', 'wish'],
);
const cap = rows[0].cap;
assert([384, 1536].includes(cap) && rows.every((r) => r.cap === cap));
const levels = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];
assert.equal(rows.length, levels.length * ids.length * 2);
// Numeric markers only. Review the actual explanation separately.
function matches({ id, answer, completed }: { id: string; answer: string; completed: boolean }) {
  if (!completed) return false;
  const s = answer.normalize('NFKC');
  if (id === 'quota') return /11:00|11時(?![1-9])/.test(s) && /11:20|11時20/.test(s);
  if (id === 'replay') return s.includes('0.391') && s.includes('0.009');
  return /17:20|17時20/.test(s.split('。')[0]) && /15分/.test(s);
}
const report = levels.map((effort) => {
  const a = rows.filter((r) => r.effort === effort);
  for (const id of ids)
    assert.deepEqual(
      a
        .filter((r) => r.id === id)
        .map((r) => r.round)
        .sort(),
      [0, 1],
    );
  const ms = a.map((r) => r.ms).sort((x, y) => x - y);
  const sum = (field: string) => a.reduce((s, r) => s + (r[field] ?? 0), 0);
  return {
    effort,
    attempts: a.length,
    completed: a.filter((r) => r.completed).length,
    ...(cap === 384 ? { accepted: a.filter((r) => r.accepted).length } : {}),
    ...(ops ? { numericMatches: a.filter(matches).length } : {}),
    medianMs: (ms[a.length / 2 - 1] + ms[a.length / 2]) / 2,
    input: sum('i'),
    output: sum('o'),
    reasoning: sum('reasoning'),
    micros: sum('micros'),
    pendingMicros: sum('reserved'),
    unfinished: a.filter((r) => !r.completed).map((r) => r.id + '-' + r.round + ' ' + r.reason),
  };
});
console.log(JSON.stringify({ cap, ops, report }, null, 2));
