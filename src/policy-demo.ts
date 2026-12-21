import { Navi } from './core.ts';
import { pairActivity, receiveActivity } from './activity.ts';
const p = '散歩アプリ';
let now = Date.parse('2026-04-10T02:00:00Z');
const n = new Navi(':memory:', () => now);
try {
  await n.chat(p, 'この案件では敬語で');
  await n.chat(p, '今日はタメ口で');
  console.log('今日', n.effective(p).tone);
  for (let i = 0; i < 2; i++) {
    now += 86400000;
    n.run(
      "INSERT INTO events(project,origin,status,body,due,sent) VALUES(?,'spark','read','過去の提案',?,?)",
      p,
      now,
      now,
    );
    console.log((await n.chat(p, 'さっきの提案は今じゃなくてよかった')).answer);
  }
  console.log('翌日以降', n.effective(p).tone, n.view(p).decisions.policies[0]);
  n.command(p, {
    op: 'memory',
    kind: '好み',
    name: '遊び方',
    value: '小さな相棒を育てるゲームが好き',
    version: 0,
  });
  receiveActivity(n, pairActivity(n, p), { prompts: ['散歩した分だけ相棒の見た目が変わったら面白そう'] });
  now += 70 * 60000;
  n.tick();
  const view = n.view(p);
  console.log('未読通知', view.events.length, '企画に用意した案', view.sparks[0]?.title);
} finally {
  n.close();
}
