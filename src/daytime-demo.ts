import { Navi } from './core.ts';
import { pairActivity, receiveActivity } from './activity.ts';
const project = '散歩アプリ';
let now = Date.parse('2026-05-06T10:00:00+09:00');
const n = new Navi(':memory:', () => now);
function show(minutes: number, label: string) {
  now += minutes * 60000;
  n.tick();
  const v = n.view(project);
  const idea = v.sparks[0];
  console.log(
    label,
    idea ? (idea.prepared ? '企画に準備' : '声をかける') : '待機',
    idea?.decision ?? '',
    '未読',
    v.events.filter((e) => e.sent).length,
  );
}
try {
  show(0, '朝');
  n.command(project, {
    op: 'memory',
    kind: '好み',
    name: '遊び方',
    value: '小さな相棒を育てるゲームが好き',
    version: 0,
  });
  receiveActivity(n, pairActivity(n, project), {
    prompts: ['散歩した分だけ相棒の見た目が変わったら面白そう'],
  });
  show(31, '壁打ちの後');
  show(60, '1時間後');
  await n.chat(project, '散歩の歩数表示を実装した');
  show(1, '会話直後');
  show(21, 'ひと段落');
  console.log(n.view(project).sparks[0]?.trial);
} finally {
  n.close();
}
