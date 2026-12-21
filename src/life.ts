// Virtual time, isolated SQLite and synthetic prompts. No provider or push credentials.
import { Navi } from './core.ts';
import { pairActivity, receiveActivity } from './activity.ts';
import { resting } from './policy.ts';

export async function life() {
  const start = Date.parse('2026-05-01T09:00:00+09:00');
  let now = start;
  const n = new Navi(':memory:', () => now);
  const p = '散歩アプリ';
  const chat = async (user: string) => {
    now += 60000;
    return { user, answer: (await n.chat(p, user)).answer };
  };
  const day = (d: number) => {
    now = start + (d - 1) * 86400000;
    n.tick();
  };
  const sent = () => n.view(p).events.filter((e) => e.sent).length;
  try {
    const development = [];
    for (const [d, lines] of [
      [1, ['こんにちは', '地図を実装した', '歩数表示を実装した', 'ありがとう！']],
      [2, ['おはよう', '同期処理が動かない', '同期処理が動かない']],
      [3, ['おはよう', '同期処理が動かない', '同期処理の原因が分かった']],
      [4, ['おはよう', 'やっと同期処理が直った！', '今日はここまで']],
      [5, ['描画処理が動かない', '今日はそっとして', 'ただいま']],
      [6, ['今日はもう疲れた', '今日はただ聞いてほしい', '一人で開発してると寂しい', 'おやすみ']],
    ] as const) {
      day(d);
      for (const text of lines) development.push({ day: d, ...(await chat(text)) });
    }
    const absent = [];
    for (let d = 7; d <= 15; d++) {
      day(d);
      absent.push(sent());
    }
    day(16);
    const back = await chat('ただいま');
    const resume = await chat('前回の続き');
    const key = pairActivity(n, p);
    n.capture(p, 'メモ', '本人', '相棒を育てるミニゲーム');
    const brainstorm = [];
    for (const [d, text] of [
      [17, '散歩するたびに色が変わったら面白い'],
      [25, '散歩した道の履歴を見られたら便利'],
      [26, '散歩の距離で相棒の服が変わったら面白い'],
    ] as const) {
      day(d);
      if (d === 17) n.command(p, { op: 'focus', minutes: 60 });
      receiveActivity(n, key, { prompts: [text] });
      now += 31 * 60000;
      n.tick();
      const early = sent();
      now += 61 * 60000;
      n.tick();
      const s = n.view(p).sparks.find((x) => x.state === 'open');
      brainstorm.push({ day: d, early, after: sent(), action: s?.decision, pass: !!s });
      if (s) n.command(p, { op: 'sparkPass', id: s.id });
    }
    day(27);
    const tired = await chat('テストが通った。今日はもう疲れた');
    const rest = resting(n, p);
    day(28);
    const listen = [];
    for (const text of [
      '今は聞いてほしい',
      '頑張っても報われないんだよね',
      '地図が動かない',
      '一緒に整理して',
    ])
      listen.push(await chat(text));
    day(29);
    const goal = '足あと';
    const promise = async (user: string) => (await n.chat(goal, user)).answer;
    await promise('一緒に歩数表示を試すって約束ね');
    day(119);
    await promise('歩数表示を実装した');
    n.command(goal, { op: 'focus', minutes: 30 });
    const focused = await promise('こんにちは');
    day(120);
    const recall = await promise('おはよう');
    const again = await promise('ただいま');
    return {
      development,
      absent,
      back,
      resume,
      brainstorm,
      tired,
      resting: rest,
      listen,
      focused,
      recall,
      again,
    };
  } finally {
    n.close();
  }
}
if (import.meta.main) console.log(JSON.stringify(await life(), null, 2));
