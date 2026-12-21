import { Navi } from './core.ts';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { wishes } from './wishes.ts';

export async function replayWishes(repeatDay: 100 | 101 = 101) {
  const folder = mkdtempSync(join(tmpdir(), 'navi-wishes-'));
  const base = Date.parse('2026-05-01T10:00+09:00'),
    p = '散歩アプリ';
  let now = base,
    calls = 0;
  const open = () =>
    new Navi(
      join(folder, 'test.db'),
      () => now,
      async () => {
        calls++;
        return '模擬応答';
      },
    );
  let n = open();
  const log = [];
  try {
    const scenes = new Map([
      [1, '歩数表示が動かない'],
      [4, '歩数表示を試した'],
      [8, 'やっと歩数表示が直った！'],
      [98, 'ナギ、将来やりたいことある？'],
      [99, '歩数表示を検証した'],
      [repeatDay, '歩数表示を検証した'],
      [104, 'また歩数表示が動かない'],
      [112, '歩数表示の原因が分かった'],
    ]);
    for (let d = 1; d <= 120; d++) {
      now = base + (d - 1) * 86400000;
      if ([80, 102].includes(d)) {
        n.close();
        n = open();
      }
      const user = scenes.get(d);
      const answer = user ? (await n.chat(p, user, d === 98, false, false, {})).answer : undefined;
      n.tick();
      now += 3600000;
      n.tick();
      if (user || d === 100 || d === 120) {
        const w = wishes(n, p)[0];
        log.push({
          day: d,
          user,
          answer: d === 98 ? answer : undefined,
          goal: w?.goal,
          step: w?.step,
          blocked: w?.blocked,
          notice: !!w?.event,
        });
      }
    }
    return {
      days: 120,
      restarts: 2,
      calls,
      lateProposals: n.row(
        "SELECT count(*) total FROM events WHERE origin='spark' AND sent>=?",
        base + 98 * 86400000,
      ).total,
      offers: n.row(
        "SELECT count(*) total FROM events WHERE origin='spark' AND reason='目標に新しい手がかり'",
      ).total,
      requests: n.taskList(p).length,
      log,
    };
  } finally {
    n.close();
    rmSync(folder, { recursive: true, force: true });
  }
}
if (import.meta.main) console.log(JSON.stringify(await replayWishes(), null, 2));
