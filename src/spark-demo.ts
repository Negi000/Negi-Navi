// Isolated demo of a Gemini prompt arriving while the owner is away.
import { Navi } from './core.ts';
import { pairActivity, receiveActivity } from './activity.ts';
import { Phone } from './phone.ts';
import { serve } from './server.ts';
let time = Date.parse('2026-04-15T02:00:00Z');
const n = new Navi(':memory:', () => time);
const p = 'ホーム';
n.command(p, {
  op: 'memory',
  name: 'ゲームの好み',
  value: '小さな相棒を育てるのが好き',
  kind: '好み',
  version: 0,
});
time += 28 * 86400000;
await n.chat(p, '散歩アプリの歩数表示を実装した');
const key = pairActivity(n, p);
receiveActivity(n, key, { prompts: ['散歩した分だけ相棒の見た目が変わったら面白そう。'] });
n.tick();
console.log('取込直後の提案数', n.view(p).sparks.length);
time += 31 * 60000;
n.tick();
const spark = n.view(p).sparks[0];
if (process.argv.includes('--phone')) {
  const phone = new Phone(n, p, 'https://demo.invalid', 'master', async (_, init) => {
    console.log('模擬受付（外部送信なし）', JSON.parse(String(init?.body)).message);
    return Response.json({ ok: true, id: 'master', spawned: false });
  });
  const session = phone.redeem(phone.pair().url.split('=')[1]);
  const run = (op: string, data: object = {}) => phone.run(session, { op, event: spark.id, ...data });
  console.log(spark.intro);
  for (const text of ['どんな感じ？', '500歩にして', '色だけ変えたい']) {
    console.log('本人　' + text);
    console.log('ナギ　' + (await run('talk', { text })).answer);
  }
  const { body } = await run('draft');
  const { key } = await run('preview', { body });
  console.log(await run('send', { key }));
} else console.log(spark);
if (process.argv.includes('--ui')) {
  serve(n).listen(4796, '127.0.0.1', () => console.log('デモ専用 http://127.0.0.1:4796'));
} else n.close();
