// No network traffic to any notification service. Clock advances without waiting overnight.
import { Navi } from './core.ts';
import { Mobile } from './mobile.ts';
import { serve } from './server.ts';
const day = 86400000,
  p = 'ホーム',
  start = Date.parse('2026-05-11T09:00:00+09:00');
let now = start;
const n = new Navi(':memory:', () => now);
for (const i of [7, 6, 5, 4, 3]) {
  now = start - i * day + 30 * 60000;
  await n.chat(p, 'おはよう');
  now += 9 * 3600000;
  await n.chat(p, '地図画面を試した');
}
now = start - 13 * 3600000;
await n.chat(p, '歩数表示で詰まった');
const mobile = new Mobile(n, {
  host: 'demo.invalid',
  send: async (_topic, body) => {
    console.log('模擬通知', body);
    return 200;
  },
});
if (process.argv.includes('--ui')) {
  now = start;
  serve(n, undefined, mobile).listen(4799, '127.0.0.1', () =>
    console.log('画面デモ（外部送信なし） http://127.0.0.1:4799'),
  );
} else {
  for (const op of ['mobileCreate', 'mobileTest', 'mobileEnable']) await mobile.command(p, { op });
  now = start;
  console.log('予定', mobile.status(p));
  now += 30 * 60000;
  n.tick();
  await mobile.pump();
  now = start + 9 * 3600000;
  await n.chat(p, '歩数表示を実装した');
  now = start + 10.25 * 3600000;
  n.tick();
  await mobile.pump();
  n.close();
}
