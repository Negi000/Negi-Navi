import { Navi } from './core.ts';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
export async function replayEchoes() {
  const dir = mkdtempSync(join(tmpdir(), 'navi-echoes-')),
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
    const scenes = new Map([
      [1, ['歩数表示が動かない']],
      [2, ['歩数表示を試した']],
      [3, ['やっと歩数表示が直った！']],
      [5, ['散歩してきたよ', 'どうして？', '散歩してきたよ']],
      [6, ['今日は歩数表示の続きをやろうかな']],
      [10, ['歩数表示が楽しかった']],
      [11, ['音声入力が動かない']],
      [12, ['音声入力を試した']],
      [13, ['音声入力が直った']],
      [14, ['音声入力が楽しかった']],
      [18, ['今日は音声入力の続きをやろうかな', 'どうしてそう思ったの？']],
      [21, ['散歩してきたよ。疲れた']],
      [27, ['思い出話は控えて', '散歩してきたよ']],
      [28, ['また思い出話して', '歩数表示、懐かしいね']],
      [90, ['散歩してきたよ']],
    ] as [number, string[]][]);
    for (let d = 1; d <= 90; d++) {
      now = start + (d - 1) * day;
      if (d === 6 || d === 80) {
        n.close();
        n = open();
      }
      for (const user of scenes.get(d) ?? []) {
        now += 60000;
        const r = await n.chat(p, user, true, false, false, {});
        log.push({
          day: d,
          user,
          answer: r.answer,
          personal: !!n.row('SELECT 1 FROM echoes WHERE turn=? AND root IS NOT NULL', r.id),
        });
      }
    }
    return { days: 90, restarts: 2, calls, personal: log.filter((x) => x.personal).length, log };
  } finally {
    n.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
if (import.meta.main) console.log(JSON.stringify(await replayEchoes(), null, 2));
