import { Navi } from './core.ts';
import { serve } from './server.ts';
let now = Date.parse('2026-05-02T10:00:00+09:00');
const n = new Navi(':memory:', () => now),
  p = 'ホーム';
await n.chat(p, 'スマートグラスが気になってる');
now += 86400000;
await n.chat(p, '道案内を試した');
now += 31 * 60000;
n.tick();
const s = n.view(p).sparks[0];
n.command(p, { op: 'sparkSave', id: s.id });
console.log('仮説', s.goal);
for (const text of ['この前の案、屋内では役立った', 'この前の案、日差しの強い屋外では合わなかった']) {
  now += 86400000;
  console.log(text, (await n.chat(p, text)).answer);
}
if (process.argv.includes('--ui'))
  serve(n).listen(4799, '127.0.0.1', () => console.log('http://127.0.0.1:4799'));
else n.close();
