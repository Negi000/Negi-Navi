// Compare actual routing and prompt sizes with a deterministic synthetic model, not real invoices.
import { Navi, type Provider } from './core.ts';
import { dialogueUsage } from './dialogue.ts';

const day = 86400000;
const cases = [
  ['おはよう', 'SSDは250GBです', 'SSDの容量は？', '地図を実装した', '歩数表示が動かない', 'ありがとう'],
  [
    'おはよう',
    '歩数表示の原因が分かった',
    'やっと歩数表示が直った！',
    'うれしいけど、公開するのが少し怖い',
    'おやすみ',
  ],
  [
    'ただいま',
    '散歩アプリに育成要素を組み合わせたい',
    '何から試せばいい？',
    'SSDの容量は足りる？',
    '今日はここまで',
  ],
  [
    '今は聞いてほしい',
    'これだけ頑張ったのに誰も見てくれなかったんだよね',
    '同期処理が動かない',
    '一緒に整理して',
    'ありがとう！',
  ],
  ['おはよう', '今日はそっとして', '今日のまとめ', 'おやすみ'],
];
export async function simulateDialogue(auto: boolean) {
  const p = '散歩アプリ';
  let time = Date.parse('2026-05-01T10:00:00+09:00');
  const calls: { question: string; chars: number; cap: number }[] = [];
  const provider: Provider = async (r) => {
    calls.push({
      question: JSON.parse(r.input).question,
      chars: r.input.length + r.instructions.length,
      cap: r.cap ?? 1200,
    });
    return '模擬応答' + calls.length + 'です。';
  };
  const n = new Navi(':memory:', () => time, provider);
  try {
    for (let d = 0; d < cases.length; d++) {
      for (const user of cases[d]) {
        time += 60000;
        await n.chat(p, user, true, true, false, auto ? {} : undefined);
      }
      time += day;
    }
    return {
      turns: cases.flat().length,
      requests: calls.length,
      characters: calls.reduce((s, c) => s + c.chars, 0),
      outputCeiling: calls.reduce((s, c) => s + c.cap, 0),
      calls,
      autoUsage: dialogueUsage(n),
    };
  } finally {
    n.close();
  }
}
if (import.meta.main)
  console.log(
    JSON.stringify({ manual: await simulateDialogue(false), auto: await simulateDialogue(true) }, null, 2),
  );
