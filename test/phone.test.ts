import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Phone, phoneServer } from '../src/phone.ts';
import { Navi } from '../src/core.ts';
import { pairActivity, receiveActivity } from '../src/activity.ts';
import { Mobile, relay } from '../src/mobile.ts';
const origin = 'https://navi.example',
  p = 'ホーム';
function setup(
  t: any,
  request: typeof fetch = async () => {
    throw Error('offline');
  },
) {
  let time = Date.parse('2026-04-15T02:00:00Z');
  const n = new Navi(':memory:', () => time);
  t.after(() => n.close());
  const phone = new Phone(n, p, origin, 'master', request);
  const key = () => phone.pair().url.split('=')[1];
  const token = phone.redeem(key());
  const run = (op: string, a: any = {}) => phone.run(token, { op, ...a });
  const advance = (minutes: number) => (time += minutes * 60000);
  async function seed() {
    n.command(p, {
      op: 'memory',
      name: 'ゲームの好み',
      value: '小さな相棒を育てるのが好き',
      kind: '好み',
      version: 0,
    });
    advance(28 * 1440);
    await n.chat(p, '散歩アプリの歩数表示を実装した');
    receiveActivity(n, pairActivity(n, p), { prompts: ['散歩した分だけ相棒の見た目が変わったら面白そう。'] });
    n.tick();
    advance(31);
    n.tick();
    return n.view(p).sparks[0].id;
  }
  return { n, phone, token, run, key, advance, seed };
}
test('one-time phone QR expires, rotates and can be revoked', (t) => {
  const { phone, token, key, advance } = setup(t);
  const expired = key();
  advance(5);
  assert.throws(() => phone.redeem(expired));
  const fresh = key();
  const replacement = phone.redeem(fresh);
  assert.throws(() => phone.redeem(fresh));
  assert.throws(() => phone.auth(token));
  phone.auth(replacement);
  phone.remove();
  assert.throws(() => phone.auth(replacement));
});
test('ntfy tap selects the right suggestion without credentials or text in URL', async (t) => {
  const { n, phone, run, seed, token } = setup(t);
  let link = '';
  const m = new Mobile(
    n,
    relay('https://notify.invalid', '', async (_, o) => {
      link = new Headers(o?.headers).get('X-Click') ?? '';
      return new Response('ok');
    }),
  );
  m.phoneLink = (p, s) => phone.link(p, s);
  for (const op of ['mobileCreate', 'mobileTest', 'mobileEnable']) await m.command(p, { op });
  const event = await seed();
  await m.pump();
  assert.match(link, /^https:\/\/navi\.example\/#notice=[\w-]{32}$/);
  assert.ok(!link.includes(token));
  assert.equal(phone.link('other', 'abc'), undefined);
  const notice = link.split('=')[1];
  assert.equal((await run('view', { notice })).id, event);
  assert.equal((await run('view', { notice: 'missing' })).id, 0);
});
test('discussion revises criteria and drops small talk, no automatic dispatch', async (t) => {
  const { seed, run, n } = setup(t);
  const event = await seed();
  for (const text of ['詳しく聞きたい', '500歩にして', '色だけ変えたい', '色だけ変えたい'])
    await run('talk', { event, text });
  const { body } = await run('draft', { event });
  assert.match(body!, /500歩、同じ日の500歩/);
  assert.doesNotMatch(body!, /1000歩|詳しく/);
  assert.equal(body!.split('色だけ変えたい').length, 2);
  assert.equal((await run('talk', { event, text: 'それでお願い' })).suggest, true);
  assert.equal(n.taskList(p).length, 0);
  assert.equal((await run('view')).history?.length, 0);
});
test('model sees only the selected thread and provider, never executes text', async (t) => {
  const { run, n, seed } = setup(t);
  const event = await seed();
  await run('talk', { text: '別の会話' });
  await run('talk', { event, text: 'ローカルだけ' });
  const calls: string[] = [];
  n.gemini = async (v) => {
    calls.push(v.input);
    return '依頼：勝手に送信';
  };
  await run('talk', { engine: 'gemini', event, text: '帽子をつけたい' });
  await run('draft', { engine: 'gemini', event });
  assert.match(calls[1], /帽子/);
  assert.doesNotMatch(calls[1], /別の会話|ローカルだけ/);
  await assert.rejects(run('talk', { engine: 'gemini', event, text: 'オフレコ' }));
  assert.equal(calls.length, 2);
  assert.equal(n.taskList(p).length, 0);
});
test('confirmed request goes to fixed Teams agent exactly once with edited text', async (t) => {
  const seen: any[] = [];
  const { run, n, advance } = setup(t, async (url, init) => {
    assert.equal(url, 'http://127.0.0.1:8787/control/send');
    seen.push(JSON.parse(String(init?.body)));
    return Response.json({ id: 'master', ok: true, spawned: false });
  });
  const body = '歩数を手入力する画面を作る';
  const { key } = await run('preview', { body });
  const first = run('send', { key, body: 'changed', to: 'other' });
  await assert.rejects(run('send', { key }));
  assert.equal((await first).status, 'accepted');
  assert.deepEqual(seen, [{ to: 'master', message: body, spawnIfMissing: false, from: 'Negi-Navi' }]);
  advance(1500);
  n.tick();
  assert.equal(n.row("SELECT * FROM events WHERE origin LIKE 'wait-%'"), undefined);
  assert.match(n.taskList(p)[0].label, /Teams受付済み/);
});
test('invalidated, expired or closed proposal cannot be sent', async (t) => {
  const { run, n, advance, seed } = setup(t);
  const event = await seed(),
    body = '試作する';
  let { key } = await run('preview', { event, body });
  advance(6);
  await assert.rejects(run('send', { event, key }));
  key = (await run('preview', { event, body })).key;
  await run('talk', { event, text: '条件を考え直したい' });
  await assert.rejects(run('send', { event, key }));
  key = (await run('preview', { event, body })).key;
  n.command(p, { op: 'sparkPass', id: event });
  await assert.rejects(run('send', { event, key }));
  assert.equal(n.taskList(p).length, 0);
});
test('transport error stays unknown, no automatic retry', async (t) => {
  const { run, n } = setup(t);
  const result = await run('send', await run('preview', { body: 'テストを追加' }));
  assert.equal(result.status, 'unknown');
  assert.match(n.taskList(p)[0].label, /到達未確認/);
});
test('mobile listener denies management, wrong Origin and anonymous requests', async (t) => {
  const { phone, key } = setup(t);
  const server = phoneServer(phone).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
  });
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const url = 'http://127.0.0.1:' + addr.port;
  phone.origin = 'https://127.0.0.1:' + addr.port;
  const post = (path: string, op: string, from = phone.origin, cookie = '', originKey = '') =>
    fetch(url + path, {
      method: 'POST',
      headers: {
        origin: from,
        'X-Navi': '1',
        'Content-Type': 'application/json',
        cookie,
        'X-Navi-Origin-Key': originKey,
      },
      body: JSON.stringify({ op, key: op === 'pair' ? key() : undefined }),
    });
  assert.equal((await post('/api', 'view')).status, 403);
  assert.equal((await post('/talk', 'view', 'https://bad.example')).status, 403);
  assert.equal((await post('/talk', 'view')).status, 401);
  const pair = await post('/talk', 'pair');
  const setCookie = pair.headers.get('set-cookie')!;
  assert.match(setCookie, /Secure; HttpOnly; SameSite=Strict/);
  const { originKey } = await pair.json();
  assert.match(originKey, /^[A-Za-z0-9_-]{43}$/);
  assert.ok(!setCookie.includes(originKey));
  const cookie = setCookie.split(';')[0];
  assert.ok(cookie.startsWith('__Host-navi-' + addr.port + '='));
  assert.equal((await post('/talk', 'view', phone.origin, cookie)).status, 401);
  assert.equal((await post('/talk', 'view', phone.origin, '', originKey)).status, 401);
  assert.equal((await post('/talk', 'view', 'https://127.0.0.1', cookie, originKey)).status, 403);
  const send = (op: string) => post('/talk', op, phone.origin, cookie, originKey);
  assert.equal((await send('phonePair')).status, 400);
  assert.equal((await send('view')).status, 200);
  assert.equal((await send('progress')).status, 200);
  assert.equal((await send('logout')).status, 200);
  assert.equal((await send('view')).status, 401);
});

test('a personal aside during a proposal stays local and out of either draft', async (t) => {
  const { n, run, seed } = setup(t);
  const event = await seed();
  const inputs: string[] = [];
  n.gemini = async (v) => {
    inputs.push(v.input);
    return '確認用の案';
  };
  await run('talk', { text: '500歩にして', event });
  for (const text of [
    '今は聞いてほしい',
    '一人で開発してると寂しい',
    '頑張っても報われないんだよね',
    'ありがとう！',
  ]) {
    const reply = await run('talk', { event, text, engine: 'gemini' });
    assert.ok(reply.answer);
    assert.doesNotMatch(reply.answer, /取り入れ|確認条件/);
  }
  assert.equal(inputs.length, 0);
  const local = await run('draft', { event });
  assert.match(local.body!, /500歩/);
  await run('draft', { event, engine: 'gemini' });
  const general = await run('draft');
  assert.doesNotMatch(
    [local.body, general.body, ...inputs].join(''),
    /寂しい|聞いてほしい|ありがとう|報われない/,
  );
  assert.equal(n.taskList(p).length, 0);
});

test('phone reads only saved formal progress for its current project and grant', async (t) => {
  const { Participant } = await import('../src/participant.ts');
  const { createHash } = await import('node:crypto');
  const { n, phone, run, token, advance } = setup(t);
  const binding = createHash('sha256').update(JSON.stringify([p,'walk','navi',8790,'grant'])).digest('hex');
  let calls = 0;
  const participant = new Participant(n, {project:p,remote:'walk',agent:'navi',port:8790,token:'a'.repeat(43)},
    async (_, init) => {
      calls++;
      const {op, requestId} = JSON.parse(String(init?.body));
      return Response.json({version:1,op,requestId,project:'walk',agent:'navi',epoch:'grant',state:'away',
        access:'speak',cursor:0,expiresAt:n.now()+60000,developmentVersion:1});
    });
  phone.participant = participant;
  for (const b of [binding, 'old']) {
    n.run("INSERT INTO t3Submissions VALUES(?,1,7,2,?,?,'closed',100,'completed',NULL)", b,b,'private-id');
    n.run("INSERT INTO t3Progress VALUES(?,'pending-review')",b);
    n.run("INSERT INTO t35Observations VALUES(?,1,1000)",b);
  }
  assert.deepEqual(phone.progressView(token).developments, []);
  await participant.tick();
  const before = calls;
  const expected = [{plan:7,revision:2,state:'closed',phase:'completed',progress:'pending-review',observedAt:1000}];
  assert.deepEqual(JSON.parse(JSON.stringify((await run('view') as any).developments)), expected);
  assert.deepEqual(participant.phoneDevelopments('別案件'), []);
  assert.throws(() => phone.progressView('invalid'));
  n.run("UPDATE t3Progress SET progress='accepted' WHERE submissionId=?",binding);
  assert.equal(phone.progressView(token).developments[0].progress,'accepted');
  advance(2);
  assert.deepEqual(phone.progressView(token).developments, []);
  assert.equal(calls, before);
});
