import { Navi } from './core.ts';
import { serve } from './server.ts';
let now = Date.parse('2026-05-01T10:00:00+09:00');
const p = 'ホーム',
  n = new Navi(':memory:', () => now);
await n.chat(p, 'スマートグラスが気になってる');
await n.chat(p, '音声認識が動かない');
console.log(
  '気に留めた問い',
  n.view(p).interests.map((x) => x.question),
);
now += 12 * 86400000;
await n.chat(p, 'カメラを調べた');
now += 31 * 60000;
n.tick();
console.log('別の話題での提案数', n.view(p).sparks.length);
await n.chat(p, '音声認識の原因は雑音だと分かった');
now += 31 * 60000;
n.tick();
const s = n.view(p).sparks[0];
console.log(s.intro, s.trial, s.success);
if (process.argv.includes('--ui'))
  serve(n).listen(4798, '127.0.0.1', () => console.log('デモ専用 http://127.0.0.1:4798'));
else {
  await n.chat(p, '音声認識が直った');
  console.log('解決後の未読提案', n.view(p).sparks.length);
  n.close();
}
