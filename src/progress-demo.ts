// Loopback-free demonstration with a private temporary chat log and a fake transport.
import { mkdtempSync, appendFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Navi } from './core.ts';
import { Phone } from './phone.ts';
import { Progress } from './progress.ts';

const dir = mkdtempSync(join(tmpdir(), 'navi-demo-'));
const file = join(dir, 'master-chat.jsonl');
const n = new Navi(':memory:');
try {
  const project = 'ホーム';
  let seq = 0,
    code = '';
  function append(event: object) {
    appendFileSync(file, JSON.stringify({ event, seq: ++seq, ts: n.now() }) + '\n');
  }
  const phone = new Phone(n, project, 'https://demo.invalid', 'master', async (_, init) => {
    const { from, message } = JSON.parse(String(init?.body));
    code = message.slice(6, 30);
    append({ kind: 'inbound', from, text: message });
    return Response.json({ ok: true, id: 'master', spawned: false });
  });
  const progress = (phone.progress = new Progress(n, project, 'master', file));
  const token = phone.redeem(phone.pair().url.split('=')[1]);
  const run = (op: string, args: object) => phone.run(token, { op, ...args });
  const send = async (body: string, reply = 0) => run('send', await run('preview', { reply, body }));
  function report(text: string) {
    append({ kind: 'text', partial: false, text: '[NAVI ' + code + ' ' + text });
    progress.scan();
    const task = n.taskList(project)[0];
    console.log(task.label + '　' + task.reports[0].body);
    return task.reports[0].id;
  }
  console.log('模擬開発・外部送信なし');
  await send(
    '歩いた分だけ育つ相棒\n確認条件　500歩の再入力で二重に成長しない。\n相談メモ（要確認）　色だけ変えたい',
  );
  report('working] 歩数の入力欄を作成中です。');
  const reply = report('ask] 見た目は色のみで進めますか？ 動きも付けますか？');
  console.log('ナギ　' + (await run('advice', { reply })).answer);
  const decision = '色だけで進めてください。';
  console.log('本人　' + decision);
  await send(decision, reply);
  report('done] 色の切り替えを実装。500歩を2回入力し、成長は1回と確認しました。');
} finally {
  n.close();
  rmSync(dir, { recursive: true, force: true });
}
