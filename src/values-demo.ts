import { Navi } from './core.ts';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { wishView } from './wishes.ts';

export async function replayValues() {
  const dir = mkdtempSync(join(tmpdir(), 'navi-values-')),
    p = 'ホーム',
    day = 86400000;
  const start = Date.parse('2026-05-01T10:00+09:00');
  let now = start,
    calls = 0;
  const open = () =>
    new Navi(
      join(dir, 'test.db'),
      () => now,
      async () => {
        calls++;
        return '模擬応答';
      },
    );
  let n = open();
  const log = [];
  try {
    const scenes = ['同期処理', '歩数表示', '音声入力', '道案内', '日誌表示'];
    for (let d = 1; d <= 180; d++) {
      now = start + (d - 1) * day;
      if (d === 10 || d === 165) {
        n.close();
        n = open();
      }
      if (d <= 20) {
        const topic = scenes[Math.floor((d - 1) / 4)];
        await n.chat(
          p,
          topic +
            ['が動かない', 'を試した', 'が直った', d <= 8 ? 'でまた詰まった' : 'が楽しかった'][(d - 1) % 4],
        );
      }
      n.tick();
      if (d === 12) {
        const w = wishView(n, p).dreams.find((x) => x.topic === '音声入力')!;
        n.command(p, { op: 'setWish', id: w.id, key: w.key, state: 'together' });
      }
      if ([4, 8, 12, 16, 20, 180].includes(d)) {
        const { values, dreams } = wishView(n, p);
        const answer = (await n.chat(p, 'ナギ、今何を大切にしてる？', true, false, false, {})).answer;
        log.push({
          day: d,
          answer,
          priority: values?.kind,
          agreed: dreams.find((x) => x.topic === '音声入力')?.goal,
          evolving: dreams.find((x) => x.topic === '道案内')?.goal,
        });
      }
    }
    return { days: 180, restarts: 2, calls, requests: n.taskList(p).length, log };
  } finally {
    n.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
if (import.meta.main) console.log(JSON.stringify(await replayValues(), null, 2));
