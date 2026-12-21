import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { Navi } from '../src/core.ts';
import { serve } from '../src/server.ts';
import { parseHistory } from '../src/collect.ts';
const origin = 'chrome-extension://' + 'a'.repeat(32);
const project = '試作';
const prompt = '散歩するたびに成長するゲームを作りたい';
async function setup(t: test.TestContext) {
  const n = new Navi(':memory:');
  const server = serve(n).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    n.close();
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const base = 'http://127.0.0.1:' + addr.port;
  const send = (path: string, data: unknown, headers: Record<string, string>) =>
    fetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(data),
    });
  const api = async (op: string) =>
    (await (await send('/api', { op, project }, { 'X-Navi': '1' })).json()) as any;
  const post = (key: string, data: unknown, from = origin) =>
    send('/gemini-activity', data, { 'X-Activity-Key': key, Origin: from });
  return { n, api, post, base, send };
}
test('activity import is opt-in, project scoped and revocable; browser cannot access the rest of the API', async (t) => {
  const { n, api, post, send } = await setup(t);
  const { value: key } = await api('pairActivity');
  assert.equal((await post(key, { probe: true }, 'https://other.example')).status, 403);
  assert.equal((await send('/api', { op: 'view', project }, { 'X-Navi': '1', Origin: origin })).status, 403);
  assert.ok(!(await post('b'.repeat(64), { probe: true })).ok);
  assert.deepEqual(await (await post(key, { probe: true })).json(), { ready: true });
  const data = {
    project: '別',
    op: 'clear',
    prompts: [prompt, prompt, 'オフレコ。' + prompt, '雑談です', '依頼：テスト'],
  };
  assert.deepEqual(await (await post(key, data)).json(), { added: 1 });
  assert.equal(n.view(project).workshop.list[0].speaker, '本人');
  assert.equal(n.view('別').workshop.list.length, 0);
  assert.equal(n.view(project).workshop.inbox.length, 1);
  assert.equal(n.view(project).tasks.length, 0);
  assert.equal(JSON.stringify(await api('view')).includes(key), false);
  assert.deepEqual(await (await post(key, data)).json(), { added: 0 });
  await api('pauseLearning');
  assert.deepEqual(await (await post(key, data)).json(), { paused: true });
  await api('resumeLearning');
  await api('clearInbox');
  assert.deepEqual(await (await post(key, { prompts: [prompt] })).json(), { added: 0 });
  const next = (await api('pairActivity')).value;
  assert.ok(!(await post(key, data)).ok);
  await api('unlinkActivity');
  assert.ok(!(await post(next, data)).ok);
});
test('usage analyzer full JSON format', () => {
  assert.deepEqual(parseHistory([{ fullTime: '2026-10-12 12:35', prompt }]), [
    { source: 'Gemini', speaker: '本人', body: prompt, stamp: '2026-10-12 12:35' },
  ]);
});
test('MV3 worker against local server with mock tab APIs: alarm, dedup, pause and stop', async (t) => {
  const { n, api, base } = await setup(t);
  const state: any = {},
    handlers: any = {};
  let opens = 0,
    period = 0;
  const storage = {
    get: async () => ({ ...state }),
    set: async (x: any) => Object.assign(state, x),
    remove: async (k: string) => {
      delete state[k];
    },
  };
  const hook = (key: string) => ({ addListener: (fn: any) => (handlers[key] = fn) });
  const chrome = {
    runtime: {
      getURL: (s: string) => origin + '/' + s,
      onInstalled: hook('install'),
      onStartup: hook('open'),
      onMessage: hook('message'),
    },
    alarms: {
      create: async (_: string, a: any) => {
        period = a.periodInMinutes;
      },
      clear: async () => {
        period = 0;
      },
      get: async () => period,
      onAlarm: hook('alarm'),
    },
    tabs: {
      create: async () => ({ id: ++opens }),
      get: async () => ({ status: 'complete', url: 'https://myactivity.google.com/product/gemini' }),
      remove: async () => {},
    },
    scripting: { executeScript: async () => [{ result: [prompt] }] },
    storage: { local: storage },
  };
  const worker = readFileSync(new URL('../integrations/gemini-activity/worker.js', import.meta.url), 'utf8');
  runInNewContext(worker, {
    chrome,
    AbortSignal,
    TextEncoder,
    setTimeout: (f: () => void) => f(),
    fetch: (url: string, init: any) => {
      assert.equal(url, 'http://127.0.0.1:4791/gemini-activity');
      return fetch(base + '/gemini-activity', { ...init, headers: { ...init.headers, Origin: origin } });
    },
  });
  const message = (op: string, key = '') =>
    new Promise((resolve) => handlers.message({ op, key }, { url: origin + '/popup.html' }, resolve));
  await handlers.open();
  assert.equal(opens, 0);
  await message('start', (await api('pairActivity')).value);
  assert.equal(period, 30);
  assert.equal(n.board(project, '').list.length, 1);
  await handlers.open();
  assert.match(state.state, /新着 0件/);
  await api('pauseLearning');
  await message('check');
  assert.equal(opens, 2);
  await message('stop');
  assert.equal(period, 0);
  assert.equal(state.key, undefined);
});
