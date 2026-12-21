// Disposable, deterministic. Timestamps below are in the owner's local time.
import { Navi } from './core.ts';
import { serve } from './server.ts';
import { pairActivity, receiveActivity } from './activity.ts';
let now = Date.parse('2026-02-11T12:00:00+09:00');
const n = new Navi(':memory:', () => now),
  p = 'ホーム';
receiveActivity(n, pairActivity(n, p), { prompts: ['相棒が少しずつ育つゲームを作りたい'] });
now = Date.parse('2026-05-12T18:00:00+09:00');
await n.chat(p, '歩数表示で詰まった');
now += 3600000;
await n.chat(p, '歩数表示を実装した');
now = Date.parse('2026-05-13T03:00:00+09:00');
n.tick();
console.log('午前3時', n.view(p).nights, '未読提案', n.view(p).sparks.length);
now += 5 * 3600000;
n.tick();
console.log('午前8時', n.view(p).sparks);
if (process.argv.includes('--ui'))
  serve(n).listen(4797, '127.0.0.1', () => console.log('デモ専用 http://127.0.0.1:4797'));
else n.close();
