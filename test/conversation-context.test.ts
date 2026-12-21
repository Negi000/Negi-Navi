import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Navi, reviewBeforeModel, type Provider } from '../src/core.ts';
import { serve } from '../src/server.ts';
import { conversationContext, responseBudget } from '../src/conversation-context.ts';

const project = '地図',
  mode = 'auto-api',
  question = '朗読会の会場について設計を比較して';
function add(n: Navi, user: string, scope = mode, p = project, archived = 0) {
  return Number(
    n.run(
      'INSERT INTO turns(project,user,answer,at,mode,archived) VALUES(?,?,?,?,?,?)',
      p,
      user,
      'ナビの提案は広場',
      n.now(),
      scope,
      archived,
    ).lastInsertRowid,
  );
}

test('source selection across three turns, 31 minutes, restart and withdrawal respects scope', (t) => {
  let now = Date.now();
  const folder = mkdtempSync(join(tmpdir(), 'navi-history-'));
  const file = join(folder, 'test.sqlite');
  let n = new Navi(file, () => now);
  t.after(() => {
    n.close();
    rmSync(folder, { recursive: true, force: true });
  });
  const open = () => conversationContext(n, project, mode, question);
  const root = add(n, '朗読会の会場は北館で決定');
  const change = add(n, '訂正、南館にします');
  const cancel = add(n, '今の変更は撤回します');
  for (const x of ['配色', '文字', '余白']) add(n, x);
  assert.equal(open().history.length, 6);
  now += 31 * 60000;
  assert.deepEqual(open().stats.sources, [root, change, cancel]);
  n.close();
  now += 86400000;
  n = new Navi(file, () => now);
  for (const m of ['api', 'gemini', 'phone-0-auto-api', 'auto-gemini', 'local'])
    add(n, '朗読会の会場は別館', m);
  add(n, '朗読会の会場は別館', mode, '別');
  add(n, '朗読会の会場は別館', mode, project, 1);
  add(n, '非公開の朗読会の会場');
  const snapshot = open();
  assert.deepEqual(snapshot.stats.sources, [root, change, cancel]);
  assert.equal(snapshot.stats.older, 3);
  assert(!JSON.stringify(snapshot.history).includes('広場'));
  n.run('UPDATE turns SET archived=1 WHERE id=?', root);
  assert.throws(snapshot.verify);
  assert.deepEqual(open().history, []);
  now += 31 * 86400000;
  assert.deepEqual(open().history, []);
  n.command(project, { op: 'pauseLearning' });
  assert.throws(open);
});

test('serialized byte budget keeps whole recent turns and isolates extended answers', (t) => {
  const n = new Navi(':memory:');
  t.after(() => n.close());
  for (let i = 0; i < 20; i++) add(n, 'あ'.repeat(1900), 'extended-api');
  const result = conversationContext(n, project, 'api', question);
  assert(result.stats.bytes <= 24576 && result.stats.excluded.capacity > 0);
  assert(result.history.length > 0 && result.history.every((x) => x.user.length === 1900 && !x.answer));
  assert.deepEqual(
    [responseBudget('こんにちは', 0), responseBudget(question, 0), responseBudget('計算して', 0)],
    [1536, 4096, 8192],
  );
});

test('one use preview binds question, mode, diary, current sources and output budget', async (t) => {
  const calls: Parameters<Provider>[0][] = [];
  const n = new Navi(':memory:', Date.now, async (r) => {
    calls.push(r);
    return '会場の広さを比べよう。';
  });
  const server = serve(n);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    n.close();
  });
  const addr = server.address();
  assert(addr && typeof addr === 'object');
  const request = async (op: string, data: object = {}, status = 200) => {
    const r = await fetch('http://127.0.0.1:' + addr.port + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Navi': '1' },
      body: JSON.stringify({
        project,
        op,
        text: question,
        ai: true,
        engine: 'api',
        auto: true,
        extended: true,
        ...data,
      }),
    });
    const body = (await r.json()) as any;
    assert.equal(r.status, status, JSON.stringify(body).slice(0, 90));
    return body;
  };
  add(n, '朗読会の会場は北館');
  for (const auto of [true, false]) {
    const ready = await request('chat', { prepare: true, auto });
    assert.equal(ready.needsContext, true);
  }
  await request('chat', {}, 400);
  assert.equal(n.row('SELECT count(*) AS c FROM turns').c, 1);
  assert.equal(n.row('SELECT count(*) AS c FROM dialogueCalls').c, 0);
  const preview = await request('contextPreview');
  assert.equal(calls.length, 0);
  for (const patch of [{ text: '別の質問' }, { auto: false }, { shareDiary: true }, { engine: 'gemini' }]) {
    const { token } = await request('contextPreview');
    await request('chat', { contextToken: token, ...patch }, 400);
  }
  const stale = await request('contextPreview');
  add(n, '訂正、南館にします');
  await request('chat', { contextToken: stale.token }, 400);
  const fresh = await request('contextPreview');
  const sent = await request('chat', { contextToken: fresh.token });
  assert.equal(sent.context.cap, 4096);
  assert.equal(calls[0].cap, 4096);
  assert.deepEqual(JSON.parse(calls[0].input).history, fresh.history);
  await request('chat', { contextToken: fresh.token }, 400);
  assert.equal(calls.length, 1);
  assert.equal(preview.history.length, 1);
});

test('manual answers exclude stale sources and never cross to ordinary history', async (t) => {
  let mutate = false;
  const calls: Parameters<Provider>[0][] = [];
  const n = new Navi(':memory:', Date.now, async (r) => {
    calls.push(r);
    if (mutate) n.run('UPDATE turns SET archived=1 WHERE project=?', project);
    return '別の案もあるよ。';
  });
  t.after(() => n.close());
  const run = (extended: boolean) =>
    n.chat(
      project,
      '予算を計算して',
      true,
      false,
      false,
      undefined,
      extended ? conversationContext(n, project, 'api', '予算を計算して').digest : undefined,
    );
  add(n, '予算は十ドル', 'api');
  await run(true);
  assert.equal(calls[0].cap, 8192);
  await run(false);
  assert(!calls[1].input.includes('別の案もあるよ'));
  mutate = true;
  await assert.rejects(run(true), /参照した会話/);
});

test('withheld correction blocks older context and a changed source cannot reuse a preview', (t) => {
  let now = Date.now();
  const n = new Navi(':memory:', () => now);
  t.after(() => n.close());
  add(n, '朗読会の会場は北館で決定');
  add(n, '訂正、会場は社外秘');
  now += 86400000;
  const preview = conversationContext(n, project, mode, question);
  assert.deepEqual(preview.history, []);
  assert.equal(preview.stats.excluded.unsafe, 1);
  const changed = add(n, '会場を再検討');
  const next = conversationContext(n, project, mode, question);
  n.run('UPDATE turns SET user=? WHERE id=?', '会場は白紙に戻す', changed);
  assert.throws(() => conversationContext(n, project, mode, question, next.digest));
  assert.throws(next.verify);
});

test('an extended submission respects private turns, homecoming, wishes and quiet time locally', async (t) => {
  let now = Date.parse('2026-05-01T10:00+09:00');
  let calls = 0;
  const n = new Navi(':memory:', () => now, async () => {
    calls++;
    return 'unexpected';
  });
  t.after(() => n.close());
  for (const message of ['同期処理が動かない', '同期処理を試した', '同期処理が直った']) {
    await n.chat(project, message);
    now += 86400000;
  }
  const say = (text: string) => n.chat(project, text, true, false, false, {}, reviewBeforeModel);
  assert.match((await say('オフレコで話そう')).answer, /保存もAPI送信もしていません/);
  assert.match((await say('ただいま')).answer, /おかえり/);
  assert.match((await say('ナギの夢は？')).answer, /同期処理/);
  for (const text of ['思い出話は控えて', '今日は静かにして', '1分後に休憩をリマインド']) {
    assert.ok((await say(text)).id);
    assert.equal(n.row('SELECT count(*) AS c FROM turns WHERE user=?', text).c, 1);
  }
  n.dialogueLimits = { daily: 0, monthly: 0 };
  assert.ok((await say(question)).id);
  assert.equal(calls, 0);
  assert.equal(n.row('SELECT count(*) AS c FROM dialogueCalls').c, 0);
});
