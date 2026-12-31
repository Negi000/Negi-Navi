import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Navi } from '../src/core.ts';
import { Phone } from '../src/phone.ts';
import { phoneOpenAI } from '../src/phone-openai.ts';
import { dialogueUsage } from '../src/dialogue.ts';

const project = 'ホーム';
function setup(t: test.TestContext) {
  const n = new Navi(':memory:', () => Date.parse('2027-05-10T10:00:00+09:00'));
  t.after(() => n.close());
  const phone = new Phone(n, project, 'https://navi.example:9472');
  const token = phone.redeem(phone.pair().url.split('=')[1]);
  const key = 'sk-synthetic-not-for-live-requests';
  phone.openAI = phoneOpenAI({ NAVI_PHONE_OPENAI_KEY: key });
  const requests: any[] = [];
  const response = { usage: { input_tokens: 123, output_tokens: 45 },
    output: [{ content: [{ type: 'output_text', text: '写真の枚数と一枚あたりの容量が分かると、見積もれるよ。' }] }] };
  let respond = () => Response.json(response);
  t.mock.method(globalThis, 'fetch', async (url: string, opts: RequestInit) => {
    assert.equal(url, 'https://api.openai.com/v1/responses');
    assert.equal(opts.redirect, 'error');
    assert.equal(new Headers(opts.headers).get('Authorization'), 'Bearer ' + key);
    const body = JSON.parse(String(opts.body));
    assert(!String(opts.body).includes(key));
    requests.push(body);
    return respond();
  });
  const run = (op: string, data = {}) => phone.run(token, { op, ...data });
  const say = (text: string, shareDiary = false) => run('talk', { engine: 'api', auto: true, text, shareDiary });
  return { n, phone, key, run, say, requests, setResponse: (f: typeof respond) => { respond = f; } };
}

test('phone-only provider uses the effective voice and opts into matching memories per request', async (t) => {
  const { n, run, key, say, requests } = setup(t);
  assert.equal(phoneOpenAI({ OPENAI_API_KEY: key }), undefined);
  n.command(project, { op: 'profile', profile: { ...n.profile(), name: 'ソラ', first: '僕', owner: 'ユウ' } });
  await n.chat(project, '今日は敬語で');
  await n.chat(project, 'SSDは250GBです');
  await n.chat('別', 'SSDは500GBです');
  const status = await run('view');
  assert.equal(status.api, false);
  assert.deepEqual(status.openAIChat, { ready: true, model: 'gpt-6-luna' });
  assert(!JSON.stringify(status).includes(key));
  assert(!n.provider);
  await assert.rejects(run('draft', { engine: 'api' }), /未設定/);
  await assert.rejects(say('オフレコ、写真の整理を手伝って'));
  await say('おはよう');
  assert.equal(requests.length, 0);
  const q = '今のSSDの容量は写真を整理するのに足りるかな？';
  assert.match((await say(q)).route!, /^OpenAI/);
  assert.deepEqual(JSON.parse(requests[0].input).memories, []);
  assert.match(requests[0].instructions, /名前「ソラ」、一人称「僕」、呼び名「ユウ」.*敬体/);
  await say(q, true);
  assert.deepEqual(JSON.parse(requests[1].input).memories, [['SSD', '250GB']]);
  assert.equal(requests[1].model, 'gpt-6-luna');
  assert.equal(requests[1].store, false);
  assert.equal(requests[1].max_output_tokens, 4096);
  assert.deepEqual(requests[1].reasoning, { effort: 'medium' });
  await say('初めての写真展、楽しみだけど少し怖いんだ。');
  assert.doesNotMatch(requests[2].input, /250GB|500GB/);
  assert.equal(requests[2].max_output_tokens, 1536);
  assert.match(requests[2].instructions, /気持ちを受け止める/);
  assert.equal(dialogueUsage(n).reported, 3);
  n.command(project, { op: 'pauseLearning' });
  await say(q, true);
  assert.deepEqual(JSON.parse(requests[3].input).memories, []);
  assert.deepEqual(JSON.parse(requests[3].input).history, []);
});

test('credit exhaustion is visible without exposing a provider body, retrying or bypassing the limit', async (t) => {
  const { n, requests, say, setResponse } = setup(t);
  n.dialogueLimits = { daily: 1, monthly: 10 };
  setResponse(() => Response.json({ error: { code: 'credit_balance_exhausted', message: 'private error' } },
    { status: 429 }));
  const result = await say('写真の整理をどう始めればいいか一緒に考えて');
  assert.match(result.route!, /ローカル.*残高/);
  assert.doesNotMatch(JSON.stringify(result), /private error/);
  assert.match((await say('次の手順を教えて')).route!, /利用枠/);
  assert.equal(requests.length, 1);
  assert.equal(dialogueUsage(n).total, 1);
});

test('no credential or an unsupported model cannot silently enable another provider', async (t) => {
  const { n, phone, requests, say, run } = setup(t);
  assert.throws(() => phoneOpenAI({ NAVI_PHONE_OPENAI_KEY: 'mock', NAVI_PHONE_OPENAI_MODEL: 'sk-not-a-model' }));
  phone.openAI!.ready = () => false;
  n.provider = async () => { throw Error('must not run'); };
  assert.equal((await run('view')).openAIChat?.ready, false);
  await assert.rejects(say('写真の整理を手伝って'), /設定/);
  assert.equal(requests.length, 0);
  assert.equal(dialogueUsage(n).total, 0);
});
