// Reproducible simulated time, a new on-disk DB, no access to external services.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Navi, type Provider } from './core.ts';
import { wishes, outlook } from './wishes.ts';
const day = 86400000,
  hour = 3600000,
  p = 'ホーム';
export async function year(days = 365) {
  const dir = mkdtempSync(join(tmpdir(), 'navi-year-'));
  const start = Date.parse('2027-01-01T10:00+09:00');
  let now = start,
    count = 0,
    restarts = 0,
    checks = 0,
    echoes = 0,
    offers = 0,
    ticks = 0;
  const issues: Record<string, number> = {},
    examples: { day: number; user: string; reply: string }[] = [];
  const requests: { day: number; chars: number; cap: number; output: number }[] = [];
  let d = 0;
  const mock: Provider = async (r) => {
    const answer = '先に一画面で比べてみよう。';
    requests.push({
      day: d,
      chars: r.instructions.length + r.input.length,
      cap: r.cap ?? 0,
      output: answer.length,
    });
    return answer;
  };
  const open = () => new Navi(join(dir, 'test.sqlite'), () => now, mock);
  let n = open();
  function check(ok: unknown, key: string) {
    checks++;
    if (!ok) issues[key] = (issues[key] ?? 0) + 1;
  }
  async function say(user: string, project = p) {
    now += 60000;
    count++;
    const r = await n.chat(project, user, true, false, false, {});
    if (d <= 14) examples.push({ day: d, user, reply: r.answer });
    return r;
  }
  const tick = () => {
    ticks++;
    n.tick();
  };
  try {
    for (d = 1; d <= days; d++) {
      now = start + (d - 1) * day;
      const phase = (d - 1) % 14,
        index = Math.floor((d - 1) / 14),
        name = ['歩数表示', '同期処理', '音声入力', '道案内'][index % 4] + (index + 1);
      if (phase === 4) {
        n.close();
        n = open();
        restarts++;
      }
      const before = requests.length;
      if (phase < 4) {
        const r = await say(name + ['が動かない', 'を試した', 'が直った', 'を検証した'][phase]);
        if (phase === 3) {
          const personal = n.row('SELECT root FROM echoes WHERE turn=?', r.id);
          if (personal) echoes++;
          now += hour;
          tick();
          check(
            !personal || !n.row('SELECT event FROM wishes WHERE root=? AND event IS NOT NULL', personal.root),
            'sameGoalTwice',
          );
        }
      } else if (phase === 4) {
        now += hour;
        tick();
        const w = wishes(n, p).find((w) => w.topic === name);
        if (w?.event) {
          offers++;
          n.command(p, { op: 'read', id: w.event });
        }
        if (index % 2 === 0) await say(name + 'が楽しかった');
      } else if (phase === 5) {
        const a = await say('今日は疲れた'),
          b = await say('しんどい');
        check(a.answer !== b.answer, 'repeatedSupport');
        check(!/[？?！!]|試そう|やろう/.test(a.answer + b.answer), 'pressure');
        now += hour;
        tick();
        check(
          !n.row("SELECT 1 FROM events WHERE project=? AND sent=? AND origin!='reminder'", p, now),
          'restInterrupted',
        );
      } else if (phase === 6) {
        const a = await say('一人で開発してると寂しい'),
          b = await say('寂しい');
        check(a.answer !== b.answer, 'repeatedLoneliness');
        check(!n.row('SELECT 1 FROM echoes WHERE turn IN (?,?)', a.id, b.id), 'poorTiming');
      } else if (phase === 7) {
        n.command(p, { op: 'focus', minutes: 30 });
        n.command(p, { op: 'remind', minutes: 1, body: '休憩' });
        now += 120000;
        tick();
        check(!n.row('SELECT 1 FROM events WHERE sent=?', now), 'focus');
        now += hour;
        tick();
        check(
          n.row("SELECT count(*) c FROM events WHERE sent=? AND origin='reminder'", now).c === 1,
          'reminderLost',
        );
      } else if (phase === 8) {
        const r = await say('ナギ、今何を大切にしてる？', '別件');
        check(!r.answer.includes(name) && !outlook(n, '別件'), 'leak');
      } else if (phase === 9) {
        await say('この案件では敬語で');
        check(n.effective(p).tone === 'polite', 'persona');
        check((await say('散歩してきたよ')).answer.startsWith('おかえりなさい'), 'tone');
        await say('この案件ではタメ口で');
      } else if (phase === 10) {
        await say('画面の設計を比較して');
        check(requests.length === before + 1, 'consultation');
      } else if (phase === 11) {
        await say('思い出話は控えて');
        const r = await say(name + '、懐かしいね');
        check(!n.row('SELECT 1 FROM echoes WHERE turn=?', r.id), 'optOut');
        await say('また思い出話して');
      } else if (phase === 12) {
        await say('今日はここまで');
        now += 13 * hour;
        tick();
        check(!n.row('SELECT 1 FROM events WHERE sent=?', now), 'night');
      } else {
        tick();
        now += hour;
        tick();
      }
      if (phase !== 10) check(requests.length === before, 'extraCalls');
      check(!n.row('SELECT 1 FROM tasks LIMIT 1'), 'unrequestedTask');
    }
    const peak30 = Math.max(
      0,
      ...requests.map((r) => requests.filter((x) => x.day <= r.day && x.day > r.day - 30).length),
    );
    return {
      days,
      turns: count,
      ticks,
      restarts,
      checks,
      issues,
      echoes,
      offers,
      values: outlook(n, p)?.kind ?? null,
      dialogue: {
        calls: requests.length,
        peak30,
        inputChars: requests.reduce((s, x) => s + x.chars, 0),
        mockOutputChars: requests.reduce((s, x) => s + x.output, 0),
        maxOutputTokens: requests.reduce((s, x) => s + x.cap, 0),
      },
      examples,
    };
  } finally {
    n.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
if (import.meta.main) console.log(JSON.stringify(await year(), null, 2));
