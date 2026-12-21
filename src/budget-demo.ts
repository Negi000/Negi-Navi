// Adversarial load: a plausible candidate every night. No real accounts, I/O or requests.
import { Navi } from './core.ts';
import { agenda, runCycle } from './agenda.ts';
import { funds } from './deliberation.ts';
import assert from 'node:assert/strict';
const day = 86400000,
  hour = 3600000,
  start = Date.parse('2027-01-01T03:00:00+09:00'),
  p = '予算テスト';
let now = start - 90 * day;
const n = new Navi(':memory:', () => now);
let judged = 0,
  generated = 0,
  held = 0,
  peak = 0,
  uncertain = 0,
  strong = 0;
try {
  n.capture(p, 'メモ', '本人', '相棒が少しずつ育つゲームを作りたい');
  n.nightEngine = {
    project: p,
    judge: async () => {
      judged++;
      return 0.9;
    },
    ask: async () => {
      generated++;
      return JSON.stringify({
        hypothesis: '歩数で見た目が変わる',
        trial: '二枚の絵を比較する',
        success: '差を説明できる',
      });
    },
  };
  for (let i = 0; i < 365; i++) {
    now = start + i * day - hour;
    await n.chat(p, '歩数表示を実装した');
    if (i % 7 === 6) n.capture(p, 'メモ', '本人', '歩数で成長する相棒の試作' + i);
    now += hour;
    n.tick();
    const before = generated;
    const plan = agenda(n, p);
    if (plan.depth === 'local') held++;
    if (plan.depth === 'judge') uncertain++;
    if (plan.depth === 'deep') strong++;
    await Promise.all([runCycle(n), runCycle(n)]);
    assert.equal(generated - before, Number(plan.depth === 'judge' || plan.depth === 'deep'));
    const b = funds(n);
    peak = Math.max(peak, b.generate.used);
    assert.ok(b.generate.used <= 4 && b.judge.used <= 7);
  }
  assert.equal(held + strong + uncertain, 365);
  assert.ok(held > 0 && strong > 0 && uncertain > 0);
  console.log(
    JSON.stringify(
      {
        days: 365,
        checks: 730,
        local: held,
        judged,
        deepWithoutJudge: strong,
        generated,
        peakSevenDays: peak,
      },
      null,
      2,
    ),
  );
} finally {
  n.close();
}
