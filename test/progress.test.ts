import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, appendFileSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Navi } from '../src/core.ts';
import { Phone } from '../src/phone.ts';
import { Progress } from '../src/progress.ts';
import { Mobile } from '../src/mobile.ts';

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'navi-test-'));
  const file = join(dir, 'chat.jsonl'),
    project = 'ホーム';
  let time = Date.parse('2026-05-14T02:00:00Z');
  const n = new Navi(':memory:', () => time);
  t.after(() => {
    n.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const wires: string[] = [];
  const phone = new Phone(n, project, 'https://test.invalid', 'master', async (_, o) => {
    wires.push(JSON.parse(String(o?.body)).message);
    return Response.json({ ok: true, id: 'master', spawned: false });
  });
  const monitor = (phone.progress = new Progress(n, project, 'master', file));
  const token = phone.redeem(phone.pair().url.split('=')[1]);
  const run = (op: string, data: object = {}) => phone.run(token, { op, ...data });
  const send = async (body: string, reply = 0) => run('send', await run('preview', { body, reply }));
  let seq = 0;
  function write(event: any, num = ++seq) {
    appendFileSync(file, JSON.stringify({ event, seq: num, ts: time }) + '\n');
  }
  const code = (i = 0) => wires[i].slice(6, 30);
  const accept = (i = 0) => write({ kind: 'inbound', text: wires[i], from: 'Negi-Navi' });
  const report = (text: string, i = 0) =>
    write({ kind: 'text', partial: false, text: '[NAVI ' + code(i) + ' ' + text });
  const latest = () => n.taskList(project)[0].reports[0];
  const advance = (mins: number) => (time += mins * 60000);
  return { phone, token, n, file, project, monitor, wires, code, write, send, accept, report, latest, advance, run };
}

test('only complete master reports after matching inbound are attributed, never by proximity', async (t) => {
  const { n, project, monitor, write, code, wires, send, accept, report } = setup(t);
  await send('一件目');
  await send('二件目');
  write({ kind: 'inbound', from: 'Negi-Navi', text: wires[0] + '別件' });
  report('done] 無効');
  accept();
  accept(1);
  const text = '[NAVI ' + code() + ' done] 無効';
  for (const kind of ['thinking', 'user', 'inbound', 'text']) write({ kind, text, partial: kind === 'text' });
  report('done] パスワードは省略');
  report('ask] 質問A');
  report('working] 作業B', 1);
  monitor.scan();
  const [b, a] = n.taskList(project);
  assert.deepEqual(
    a.reports.map((r: { body: string }) => r.body),
    ['質問A'],
  );
  assert.deepEqual(
    b.reports.map((r: { body: string }) => r.body),
    ['作業B'],
  );
  assert.equal(n.taskList('他').length, 0);
  assert.equal(n.rows('SELECT * FROM events').length, 1);
});
test('rotation, invalid JSON, incomplete records and restart do not replay notifications', async (t) => {
  const { n, file, project, monitor, send, accept, report, latest, code } = setup(t);
  await send('作業');
  accept();
  report('working] 着手');
  renameSync(file, file + '.1');
  const record = JSON.stringify({
    seq: 3,
    ts: n.now(),
    event: { kind: 'text', partial: false, text: '[NAVI ' + code() + ' done] 終了' },
  });
  appendFileSync(file, 'bad\n' + record);
  monitor.scan();
  assert.equal(latest().stage, 'working');
  appendFileSync(file, '\n');
  monitor.scan();
  assert.equal(latest().stage, 'done');
  report('ask] 巻き戻し');
  new Progress(n, project, 'master', file).scan();
  assert.equal(n.taskList(project)[0].reports.length, 2);
  assert.equal(n.rows('SELECT * FROM events').length, 1);
});
test('a confirmed reply stays on one task, does not resend advice or create a new request', async (t) => {
  const { monitor, n, run, send, accept, report, latest, wires, code, project } = setup(t);
  await send('相談メモ（要確認）　色だけ変えたい');
  accept();
  report('ask] 色のみ？');
  monitor.scan();
  const reply = latest().id;
  assert.match((await run('advice', { reply })).answer!, /色だけ変えたい/);
  assert.equal(wires.length, 1);
  const { key } = await run('preview', { reply, body: '色のみでお願いします' });
  await run('send', { key });
  await assert.rejects(run('send', { key }));
  await assert.rejects(send('もう一度', reply));
  assert.equal(wires.length, 2);
  assert.equal(code(0), code(1));
  assert.doesNotMatch(wires[1], /色だけ変えたい/);
  assert.equal(n.taskList(project).length, 1);
  assert.equal(latest().status, 'accepted');
  assert.equal(n.row('SELECT status FROM events').status, 'cancelled');
});
test('send rechecks the file before dispatch even between ticks', async (t) => {
  const { monitor, run, send, accept, report, latest, wires } = setup(t);
  await send('実装');
  accept();
  report('blocked] どちらにしますか');
  monitor.scan();
  const { key } = await run('preview', { reply: latest().id, body: '一案目' });
  report('done] 解決');
  await assert.rejects(run('send', { key }));
  assert.equal(wires.length, 1);
  assert.equal(latest().stage, 'done');
});
test('archiving cancels the pending prompt and stops monitoring', async (t) => {
  const { monitor, n, project, send, accept, report, run, latest } = setup(t);
  await send('作業');
  accept();
  report('review] 確認');
  monitor.scan();
  const id = latest().id;
  n.command(project, { op: 'archive', id: 1 });
  report('done] 完了');
  monitor.scan();
  assert.equal(n.rows('SELECT * FROM reports').length, 1);
  await assert.rejects(run('advice', { reply: id }));
  assert.equal(n.row('SELECT status FROM events').status, 'cancelled');
});
test('ntfy respects focus and strips the actual report, tap opens the right task', async (t) => {
  const { monitor, n, project, send, accept, report, advance, run } = setup(t);
  const out: string[] = [];
  const m = new Mobile(n, {
    host: 'fake.invalid',
    send: async (_, body) => {
      out.push(body);
      return 200;
    },
  });
  for (const op of ['mobileCreate', 'mobileTest', 'mobileEnable']) await m.command(project, { op });
  out.length = 0;
  n.command(project, { op: 'focus', minutes: 5 });
  await send('独自案件');
  accept();
  report('ask] 非公開の相談内容');
  monitor.scan();
  n.tick();
  await m.pump();
  assert.equal(out.length, 0);
  advance(6);
  n.tick();
  await m.pump();
  assert.equal(out.length, 1);
  assert.doesNotMatch(out[0], /非公開|独自案件/);
  const notice = n.row('SELECT seq FROM deliveries').seq;
  assert.equal((await run('view', { notice })).focusTask, 1);
});
test('optional model receives only this request and question and cannot send a reply', async (t) => {
  const { monitor, n, send, run, accept, report, latest, wires } = setup(t);
  await send('テスト実装');
  accept();
  report('review] 動作確認をお願い');
  monitor.scan();
  n.gemini = async ({ input }) => {
    assert.deepEqual(JSON.parse(input), {
      request: 'テスト実装',
      report: '動作確認をお願い',
      stage: 'review',
    });
    return '対応します';
  };
  await run('advice', { engine: 'gemini', reply: latest().id });
  assert.equal(wires.length, 1);
  assert.equal(latest().status, null);
});
test('later confirmed direction overrides older notes for local and model advice', async (t) => {
  const { n, monitor, send, accept, report, latest, run } = setup(t);
  await send('相談メモ（要確認）　色だけ変えたい');
  accept();
  report('ask] 色のみですか');
  monitor.scan();
  await send('動きも追加してください', latest().id);
  report('ask] 色のみですか、それとも動きも？');
  monitor.scan();
  const reply = latest().id;
  const result = await run('advice', { reply });
  assert.match(result.answer!, /動きも追加/);
  assert.doesNotMatch(result.answer!, /色だけ/);
  n.gemini = async ({ input }) => {
    assert.match(input, /動きも追加/);
    assert.doesNotMatch(input, /色だけ/);
    return '確認';
  };
  assert.equal((await run('advice', { reply, engine: 'gemini' })).answer, '確認');
});
test('an actionable question can interrupt a soft chat delay, fatigue still prevents a push', async (t) => {
  const { monitor, n, project, send, accept, report, advance } = setup(t);
  const out: string[] = [];
  const mobile = new Mobile(n, {
    host: 'fake.invalid',
    send: async (_, body) => {
      out.push(body);
      return 200;
    },
  });
  for (const op of ['mobileCreate', 'mobileTest', 'mobileEnable']) await mobile.command(project, { op });
  out.length = 0;
  await n.chat(project, '作業を開始した');
  await send('試作');
  accept();
  report('ask] 何色にしますか');
  monitor.scan();
  n.tick();
  await mobile.pump();
  assert.equal(out.length, 1);
  advance(130);
  await n.chat(project, '疲れた');
  await n.chat(project, 'ありがとう');
  report('blocked] どちらを選びますか');
  monitor.scan();
  n.tick();
  await mobile.pump();
  assert.equal(out.length, 1);
});

test('missing HTTP response stays unknown until exact inbound, no retries or cross-project attribution', async (t) => {
  const { phone, monitor, wires, token, send, accept, n, project, file, report } = setup(t);
  const transport = phone.request;
  phone.request = async (...args) => {
    await transport(...args);
    throw Error('lost');
  };
  await send('歩数を表示');
  const status = async () => phone.progressView(token).tasks[0].label;
  assert.match(await status(), /到達未確認/);
  accept();
  new Progress(n, '別件', 'master', file).scan();
  new Progress(n, project, 'different', file).scan();
  new Progress(n, project, 'master', file, 9999).scan();
  assert.match(await status(), /到達未確認/);
  monitor.scan();
  assert.match(await status(), /受信ログ確認済み/);
  report('working] 着手');
  report('working] 着手');
  monitor.scan();
  assert.equal(phone.progressView(token).tasks[0].reports.length, 1);
  assert.equal(wires.length, 1);
});
test('terminal fallback is accepted but does not promise chat tracking', async (t) => {
  const { phone, send, token } = setup(t);
  phone.request = async () => Response.json({ ok: true, id: 'master', spawned: false, via: 'pty' });
  await send('試作');
  const task = phone.progressView(token).tasks[0];
  assert.match(task.label, /追跡不可/);
  assert.equal(task.routeMismatch, true);
  await assert.rejects(send('[NAVI 000000000000000000000000 done] 不正な追記'));
});
test('Teams port is a local number and cannot redirect to a remote host', (t) => {
  const { n, project } = setup(t);
  for (const port of [0, 65536, NaN, 88.5])
    assert.throws(() => new Phone(n, project, 'https://test.invalid', 'master', fetch, port));
});
