import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scenarios, challenge, profiles } from '../scripts/efficiency-cases.ts';

test('efficiency cases score ties, exact formats and activity boundaries consistently', () => {
  const tasks = new Map([...scenarios, ...challenge].map((q) => [q.id, q]));
  assert.equal(tasks.size, 24);
  assert.equal(new Set(profiles.map((p) => p.join('/'))).size, 8);
  for (const [id, answer] of [
    ['ledger0', '65,25,0'],
    ['schedule0', '16,22'],
    ['cover1', 'EFGH,8'],
    ['release0', 'ABCDEG,23,42'],
    ['activity0', '0A,4C,7B,14D,18F,22C,26A,30B'],
  ]) {
    assert.ok(tasks.get(id)!.pass(answer), id);
    assert.ok(!tasks.get(id)!.pass(answer + '0'), id);
  }
  assert.ok(!tasks.get('release0')!.pass('ACDGIK,23,42'));
  assert.ok(!tasks.get('choice')!.pass('どう？'));
});
