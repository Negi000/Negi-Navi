import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ValidationBudget, monthlyMicros } from '../scripts/validation-budget.ts';

test('OpenAI validation shares the last slot across processes and rolls over in Japan', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'month-'));
  let now = Date.parse('2027-01-31T23:59:59+09:00');
  const a = new ValidationBudget(dir, () => now),
    b = new ValidationBudget(dir, () => now);
  t.after(() => {
    a.close();
    b.close();
    rmSync(dir, { recursive: true, force: true });
  });
  assert.equal(monthlyMicros, 100000000);
  assert.throws(() => a.reserve('x', -1));
  const id = a.reserve('x', monthlyMicros);
  assert.throws(() => b.reserve('y', 1));
  b.settle(id, 1);
  assert.throws(() => a.settle(id, 1));
  const unknown = b.reserve('y', monthlyMicros - 1);
  assert.equal(a.status().pending, 1);
  const restarted = new ValidationBudget(dir, () => now);
  try {
    assert.throws(() => restarted.reserve('z', 1));
  } finally {
    restarted.close();
  }
  now += 1000;
  assert.equal(a.status().month, '2027-02');
  assert.equal(a.status().used, 0);
  b.settle(unknown, 20);
  assert.equal(a.status().used, 0);
  const over = a.reserve('x', 10);
  assert.throws(() => b.settle(over, 11));
  assert.throws(() => a.reserve('z', 1));
});

test('discovery keeps named variants and unknown future models separate from paid selection', async () => {
  const { catalogue, current } = await import('../scripts/openai-models.ts');
  const ids = [
    'gpt-5.6-luna',
    'gpt-6.3-astra',
    'gpt-9-new-family',
    'gpt-6-luna',
    'gpt-6.2-sol',
    'gpt-6.1-terra',
  ];
  const rows = catalogue(ids.map((id) => ({ id })));
  assert.deepEqual(rows.map((r) => r.id).sort(), ids.sort());
  assert.equal(rows.find((r) => r.id === 'gpt-9-new-family')?.priced, false);
  assert.equal(rows.find((r) => r.id === 'gpt-5.6-luna')?.priced, true);
  assert.deepEqual(
    rows
      .filter((r) => r.defaultComparison)
      .map((r) => r.id)
      .sort(),
    [...current].sort(),
  );
  assert.ok(current.includes('gpt-6.3-astra'));
});
