import { Navi } from './core.ts';
import { pairActivity, receiveActivity } from './activity.ts';
const p = '相棒';
for (const probability of [null, 0.4, 0.93]) {
  let now = Date.parse('2026-02-11T12:00:00+09:00');
  const n = new Navi(':memory:', () => now);
  if (probability !== null) {
    receiveActivity(n, pairActivity(n, p), { prompts: ['相棒が少しずつ育つゲームを作りたい'] });
    now = Date.parse('2026-05-12T18:00:00+09:00');
    await n.chat(p, '歩数表示を実装した');
  }
  n.nightEngine = {
    project: p,
    judge: async () => probability ?? 0,
    ask: async () =>
      JSON.stringify({
        hypothesis: '歩数を相棒の成長に使える',
        trial: '歩く前と後の姿を紙に描く',
        success: '成長した点を説明できる',
      }),
  };
  now = Date.parse('2026-05-13T03:00:00+09:00');
  n.tick();
  await n.think();
  const { status, judged, generated } = n.view(p).decisions.thinking;
  console.log(
    probability === null ? '動きなし' : '模擬判定 ' + probability,
    status,
    '判定',
    judged,
    '生成',
    generated,
  );
  n.close();
}
