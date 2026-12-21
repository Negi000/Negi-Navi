// The demo uses an isolated clock and database. No cloud calls.
import { Navi } from './core.ts';
import { serve } from './server.ts';
import { pairActivity, receiveActivity } from './activity.ts';
let now = Date.parse('2026-02-01T10:00:00+09:00');
const p = 'ホーム',
  day = 86400000,
  n = new Navi(':memory:', () => now);
const say = async (s: string) => console.log(s, '→', (await n.chat(p, s)).answer);
await say('一緒に歩数表示を試すって約束ね');
await say('地図を実装した');
now += 89 * day;
await say('歩数表示を実装した');
now += day;
await say('おはよう');
await say('このプロジェクトをどう思う？');
const key = pairActivity(n, p);
n.capture(p, 'メモ', '本人', '相棒を育てるミニゲーム');
function pitch(text: string) {
  now += 60000;
  receiveActivity(n, key, { prompts: [text] });
  now += 31 * 60000;
  n.tick();
  return n.view(p).sparks.find((x) => x.state === 'open')!;
}
const first = pitch('散歩するたびに色が変わったら面白い');
n.command(p, { op: 'sparkSave', id: first.id });
await say('この前の案、手間が大きかった');
await say('散歩の機能を増やそうと思う。ナギはどう思う？');
now += 8 * day;
console.log('次の提案', pitch('散歩した道の履歴を見られたら便利').trial);
if (process.argv.includes('--ui'))
  serve(n).listen(4798, '127.0.0.1', () => console.log('デモ専用 http://127.0.0.1:4798'));
else n.close();
