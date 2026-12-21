// Start a real Negi-Teams server with an isolated, deterministic CLI instead of a paid model.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, writeFileSync, readFileSync, symlinkSync, rmSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer, request, type Server } from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { Navi } from '../src/core.ts';
import { Phone, phoneServer } from '../src/phone.ts';
import { Progress } from '../src/progress.ts';

const entry = resolve(process.argv[2] || '../Negi-Teams-main', 'dist/server/server/index.js');
assert(existsSync(entry), 'Teamsをビルドし、ディレクトリを指定してください');
async function listen(server: Server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const a = server.address();
  assert(a && typeof a === 'object');
  return a.port;
}
async function close(server: Server) {
  await new Promise<void>((r) => server.close(() => r()));
}
async function until<T>(fn: () => Promise<T>) {
  for (let i = 0; i < 120; i++) {
    const x = await fn();
    if (x) return x;
    await wait(100);
  }
  throw Error('応答待ちがタイムアウトしました');
}
const dir = mkdtempSync(join(tmpdir(), 'navi-e2e-'));
const log = join(dir, 'chat.jsonl'),
  db = join(dir, 'n.sqlite'),
  origin = 'https://navi.invalid';
const probe = createServer(),
  port = await listen(probe);
await close(probe);
symlinkSync(process.execPath, join(dir, 'node'));
writeFileSync(
  join(dir, 'claude'),
  `#!/usr/bin/env node
const rl=require('node:readline').createInterface({input:process.stdin});
rl.on('line',line=>{
 const x=JSON.parse(line);if(x.type!=='user')return;
 console.log(JSON.stringify({...x,isReplay:true}));
 const text=JSON.stringify(x.message.content);
 require('node:fs').appendFileSync('received',text+'\\n');
 const code=text.match(/NAVI ([a-f0-9]{24})/)[1];
 const isReply=text.includes('色だけ');
 if(isReply){
   const color=steps=>steps>=3000?'green':'gray';
   require('node:assert/strict').equal(color(2999),'gray');
   require('node:assert/strict').equal(color(3000),'green');
 } else require('node:assert/strict').match(text,/架空の歩数/);
 const answer=isReply?'done] 色の切替を確認。架空の歩数で2件成功。':'ask] 色だけにしますか？';
 console.log(JSON.stringify({type:'assistant',message:{role:'assistant',content:[{type:'text',text:'[NAVI '+code+' '+answer}]}}));
 console.log(JSON.stringify({type:'result',subtype:'success',is_error:false,result:''}));
});
`,
  { mode: 0o700 },
);
writeFileSync(
  join(dir, 'ebi-team.config.json'),
  JSON.stringify({
    fixedEbi: [
      { id: 'master', kind: 'master', ui: 'chat', brain: 'claude', cwd: dir, notifySubscribe: false },
    ],
  }),
);
const child = spawn(process.execPath, [entry], {
  cwd: dir,
  detached: true,
  env: {
    PATH: dir,
    HOME: dir,
    EBI_HOST: '127.0.0.1',
    EBI_PORT: String(port),
    EBI_MASTER_CHAT_LOG_PATH: log,
    EBI_IDLE_NOTIFY: 'off',
  },
});
let trace = '';
for (const s of [child.stdout, child.stderr]) s.on('data', (b) => (trace = (trace + b).slice(-3500)));
const drop = process.argv.includes('--lose-response');
let lost = false;
const transport: typeof fetch = async (url, init) => {
  const res = await fetch(url, init);
  if (drop && !lost) {
    lost = true;
    await res.body?.cancel();
    throw Error('Simulated loss of receipt');
  }
  return res;
};
let reader!: Progress;
let cookie = '',
  local = 0,
  n: Navi,
  server: Server;
async function boot() {
  n = new Navi(db);
  const phone = new Phone(n, '歩数', origin, 'master', transport, port);
  reader = phone.progress = new Progress(n, '歩数', 'master', log, port);
  server = phoneServer(phone);
  local = await listen(server);
  if (!cookie) await call('pair', { key: phone.pair().url.split('=')[1] });
}
async function call(op: string, data: object = {}, status = 200): Promise<any> {
  return new Promise((ok, fail) => {
    const req = request(
      {
        host: '127.0.0.1',
        port: local,
        path: '/talk',
        method: 'POST',
        headers: { host: 'navi.invalid', origin, cookie, 'x-navi': '1', 'content-type': 'application/json' },
      },
      (res) => {
        let out = '';
        res.on('data', (c) => (out += c));
        res.on('end', () => {
          if (res.statusCode !== status) return fail(Error(res.statusCode + ' ' + out));
          if (res.headers['set-cookie']) cookie = res.headers['set-cookie'][0].split(';')[0];
          ok(JSON.parse(out));
        });
      },
    );
    req.on('error', fail);
    req.end(JSON.stringify({ op, ...data }));
  });
}
try {
  await until(async () => {
    if (child.exitCode != null) throw Error('Teams stopped');
    const res = await fetch('http://127.0.0.1:' + port + '/control/agents').catch(() => null);
    return res?.ok && ((await res.json()) as any).agents.some((a: any) => a.id === 'master');
  });
  await boot();
  const draft = await call('preview', { body: '開発依頼　架空の歩数で相棒の表情を変える小さな試作。' });
  const sent = await call('send', { key: draft.key });
  assert.equal(sent.status, drop ? 'unknown' : 'accepted');
  if (!drop) assert.equal(sent.via, 'chat');
  assert.match((await call('progress')).tasks[0].label, drop ? /到達未確認/ : /受付済み/);
  await call('send', { key: draft.key }, 400);
  const latest = async () => {
    reader.scan();
    return (await call('progress')).tasks[0]?.reports[0];
  };
  const ask = await until(latest);
  assert.equal(ask.stage, 'ask');
  await close(server!);
  n!.close();
  await boot();
  assert.equal((await latest()).id, ask.id);
  const reply = await call('preview', { body: '色だけでお願いします。', reply: ask.id });
  const answered = await call('send', { key: reply.key });
  assert.equal(answered.task, sent.task);
  assert.equal(answered.via, 'chat');
  await until(async () => (await latest())?.stage === 'done');
  const task = (await call('view')).tasks[0];
  assert.deepEqual(
    task.reports.map((x: any) => x.stage),
    ['done', 'ask'],
  );
  assert.equal(task.id, sent.task);
  assert.equal(readFileSync(join(dir, 'received'), 'utf8').trim().split('\n').length, 2);
  const other = new Progress(n!, '別案件', 'master', log, port);
  other.scan();
  assert.equal(n!.taskList('別案件').length, 0);
  await call('send', { key: reply.key }, 400);
  await close(server!);
  n!.close();
  await boot();
  reader.scan();
  assert.deepEqual((await call('progress')).tasks[0].reports, task.reports);
  assert.equal(n!.row('SELECT count(*) count FROM reports').count, 2);
  console.log(
    JSON.stringify(
      {
        receiver: 'test CLI',
        task: task.id,
        delivery: sent.status,
        via: sent.via,
        question: ask.body,
        restart: true,
        reply: task.reports[1].answer,
        report: task.reports[0].body,
        requests: 1,
        answers: 1,
      },
      null,
      2,
    ),
  );
} catch (e) {
  console.error(trace);
  throw e;
} finally {
  if (server!?.listening) await close(server!);
  n!?.close();
  if (child.pid)
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {}
  if (child.exitCode === null && !child.signalCode) await once(child, 'exit');
  rmSync(dir, { recursive: true, force: true });
}
