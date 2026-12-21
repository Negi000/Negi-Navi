import { Navi } from './core.ts';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import { continuity } from './continuity.ts';

export async function replay() {
  const base = Date.parse('2026-05-01T10:00+09:00');
  const folder = mkdtempSync(join(tmpdir(), 'navi-continuity-'));
  let now = base,
    calls = 0;
  const open = () =>
    new Navi(
      join(folder, 'db'),
      () => now,
      async () => {
        calls++;
        return '模擬応答';
      },
    );
  let n = open();
  const p = '散歩アプリ',
    log = [];
  try {
    const scenes = new Map([
      [1, ['歩数表示が動かない']],
      [3, ['歩数表示を試した', '最近何が気になってる？']],
      [9, ['歩数表示の原因が分かった', '考えが変わったことある？']],
      [10, ['おはよう']],
      [12, ['やっと歩数表示が直った！', '思い入れのある機能は？']],
      [102, ['今何が気になってる？', '思い入れのある機能は？']],
      [103, ['また歩数表示が動かない', '最近考えが変わったことある？']],
    ]);
    for (let d = 1; d <= 103; d++) {
      now = base + (d - 1) * 86400000;
      n.tick();
      if (d === 10 || d === 80) {
        n.close();
        n = open();
      }
      const lines = scenes.get(d);
      if (!lines) continue;
      const turns = [];
      for (const user of lines) {
        now += 60000;
        const { answer } = await n.chat(p, user, true, false, false, {});
        turns.push({ user, answer });
      }
      log.push({ day: d, turns, state: continuity(n, p)[0] });
    }
    return { days: 103, restarts: 2, calls, log };
  } finally {
    n.close();
    rmSync(folder, { recursive: true, force: true });
  }
}
if (import.meta.main) console.log(JSON.stringify(await replay(), null, 2));
