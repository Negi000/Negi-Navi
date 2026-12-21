import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { Navi, type Provider } from '../src/core.ts';
import { TeamActivity, ActivityRejected } from '../src/team-activity.ts';
import { teamPrompt, teamModel, terms, infer, type TeamModel } from '../src/team-model.ts';
import { Participant } from '../src/participant.ts';

const project = 'ホーム',
  agent = 'navi',
  channel = 'lounge',
  token = 'a'.repeat(43);
const rates = { name: 'fixture', inputRate: 1000, outputRate: 2000, daily: 4864 };
const question = '@navi #AI おやつに何を選ぶ？';
const answer = '僕なら季節の果物がいいな。';
function fixture(t: TestContext, generate: Provider, daily = rates.daily) {
  let now = Date.parse('2027-05-11T10:00:00+09:00');
  const n = new Navi(':memory:', () => now);
  t.after(() => n.close());
  n.command(project, {
    op: 'profile',
    profile: { ...n.profile(), first: '僕', owner: '非公開の名前', character: '慎重な秘密の設定' },
  });
  const model = { ...rates, daily, generate };
  const config = { token, channel, limit: 3, model };
  const boot = () => {
    const activity = new TeamActivity(n, project, agent, config);
    activity.bind('binding');
    return activity;
  };
  const activity = boot();
  activity.set(true);
  n.run('UPDATE t1Consent SET since=?', Date.now() - 10000);
  const sent: any[] = [];
  let blocked = false;
  const tick = (text = question, seq = 1, a = activity) =>
    a.tick(
      'binding',
      () => true,
      async (op, fields) => {
        sent.push({ op, ...fields });
        if (op === 'activityFeed')
          return { channel, messages: [{ actor: 'peer', at: Date.now(), seq, text }] };
        if (op === 'reserveActivity') {
          if (blocked) throw new ActivityRejected('拒否');
          return { ticket: 'ticket', deadline: Date.now() + 60000, runMicros: 4864 };
        }
        return { state: fields.text ? 'posted' : 'silent' };
      },
    );
  return {
    n,
    activity,
    config,
    tick,
    sent,
    boot,
    block: () => (blocked = true),
    advance: () => (now += 86400000),
  };
}

test('LLM settings and consent are isolated from ordinary participation', async (t) => {
  assert.equal(teamModel({ OPENAI_API_KEY: 'fake', NAVI_MODEL: 'personal' }), undefined);
  assert.throws(() => teamModel({ OPENAI_API_KEY: 'fake', NAVI_T1_MODEL: 'demo' }));
  const { n, config } = fixture(t, async () => answer);
  const p = new Participant(
    n,
    { project, agent, remote: 'walk', port: 8790, token: 'm'.repeat(43), activity: config },
    async (_, init) => {
      const r = JSON.parse(String(init!.body));
      return Response.json({
        ...r,
        agent,
        epoch: 'demo',
        state: 'active',
        access: 'speak',
        expiresAt: 9999999999999,
        cursor: 0,
        through: 0,
        events: [],
      });
    },
  );
  await p.command({ op: 't1Mode', epoch: 'demo', mode: 'auto' });
  const consent = { op: 't1Activity', epoch: 'demo', enabled: true, channel, limit: 3, confirm: true };
  assert.throws(() => p.command(consent));
  assert.throws(() => p.command({ ...consent, pricing: { ...terms(config.model), daily: 1 } }));
  await p.command({ ...consent, pricing: p.view().activity!.pricing });
  assert.equal(p.view().activity!.enabled, true);
  assert(!JSON.stringify(p.view()).includes(token));
});
test('only an explicitly marked clean post goes to the provider, with a bounded public persona', async (t) => {
  const { n } = fixture(t, async () => answer);
  for (const s of [
    '@navi 普通の投稿',
    '@peer #AI お茶',
    '@navi #AI 返信不要',
    '@navi #AI オフレコ',
    '@navi #AI https://example.org',
    '@navi #AI user@demo.net',
    '@navi #AI 090-1111-2222',
    '@navi #AI ' + 'あ'.repeat(601),
  ])
    assert.equal(teamPrompt(n, project, agent, s), undefined);
  const req = teamPrompt(n, project, agent, question)!;
  assert.equal(req.input, 'おやつに何を選ぶ？');
  assert.match(req.instructions, /僕/);
  assert.match(req.instructions, /やり直/);
  assert.doesNotMatch(JSON.stringify(req), /非公開|秘密の設定|ホーム|@navi/);
});
test('reserve first, bill reported usage separately, no duplicate provider call after restart or budget exhaustion', async (t) => {
  let calls = 0;
  const f = fixture(t, async (r) => {
    calls++;
    assert.equal(f.sent.at(-1).expectedMicros, 4864);
    assert.equal(f.activity.view().spending.reserved, 4864);
    assert.equal(r.cap, 384);
    r.usage!(120, 40);
    return answer;
  });
  await f.tick();
  assert.equal(f.sent.at(-1).text, answer);
  assert.equal(f.activity.view().spending.estimated, 200);
  assert.equal(f.activity.view().spending.unknown, 0);
  await f.tick(question + '！', 2, f.boot());
  assert.equal(calls, 1);
  f.advance();
  await f.tick(question, 2, f.boot());
  assert.equal(calls, 1);
  await f.tick(question + '！', 3, f.boot());
  assert.equal(calls, 1);
  await f.tick('@navi #AI 帰り道に何を選ぶ？', 4, f.boot());
  assert.equal(calls, 2);
  assert.equal(f.sent.at(-1).text, undefined);
});
test('generation error, missing usage, refusal, overrun or unsafe text never posts or refunds the attempt', async (t) => {
  for (const result of [
    'error',
    'unknown',
    'overrun',
    'SKIP',
    '@owner',
    'https://example.org',
    'APIキー',
    '実行しました',
    '台本の好きな一節を味わってみたいです。ુલ',
  ]) {
    const f = fixture(t, async (r) => {
      if (result === 'error') throw Error('timeout');
      if (result !== 'unknown') r.usage!(result === 'overrun' ? 6000 : 100, 2);
      return result;
    });
    await f.tick();
    assert.equal(f.sent.at(-1).op, 'finishActivity');
    assert.equal(f.sent.at(-1).text, undefined);
    assert.equal(f.activity.view().spending.reserved, 4864);
  }
});
test('reservation rejection, focus and cancellation during generation never send a reply', async (t) => {
  for (const op of ['blocked', 'focus', 'stop']) {
    let calls = 0;
    const f = fixture(t, async (r) => {
      calls++;
      if (op === 'stop') f.activity.set(false);
      else f.n.command(project, { op: 'focus', minutes: 15 });
      r.usage!(20, 20);
      return answer;
    });
    if (op === 'blocked') f.block();
    await f.tick();
    assert.equal(calls, op === 'blocked' ? 0 : 1);
    assert.equal(f.activity.view().spending.reserved, op === 'blocked' ? 0 : 4864);
    assert.equal(f.sent.at(-1).text, undefined);
  }
});
test('Responses adapter sends only this turn with store disabled and no tools', async (t) => {
  const { n } = fixture(t, async () => answer);
  const model = teamModel({
    OPENAI_API_KEY: 'test-only',
    NAVI_T1_MODEL: 'fixture',
    NAVI_T1_INPUT_RATE: '1000',
    NAVI_T1_OUTPUT_RATE: '2000',
    NAVI_T1_DAILY_MICROS: '4864',
  })!;
  t.mock.method(globalThis, 'fetch', async (url: string, opts: RequestInit) => {
    assert.equal(url, 'https://api.openai.com/v1/responses');
    const body = JSON.parse(String(opts.body));
    assert.deepEqual(Object.keys(body).sort(), [
      'input',
      'instructions',
      'max_output_tokens',
      'model',
      'store',
    ]);
    assert.equal(body.store, false);
    assert.equal(body.input, 'おやつに何を選ぶ？');
    return Response.json({
      status: 'completed',
      output: [{ content: [{ type: 'output_text', text: answer }] }],
      usage: { input_tokens: 120, output_tokens: 40 },
    });
  });
  assert.equal(
    await infer(model, teamPrompt(n, project, agent, question)!, new AbortController().signal, (i, o, x) =>
      assert.deepEqual([i, o, x], [120, 40, 200]),
    ),
    answer,
  );
});

const multiEnv = {
  NAVI_T1_MODEL: 'fixture',
  NAVI_T1_INPUT_RATE: '1000',
  NAVI_T1_OUTPUT_RATE: '2000',
  NAVI_T1_DAILY_MICROS: '4864',
  OPENAI_API_KEY: 'openai-test',
  GEMINI_API_KEY: 'gemini-test',
  ANTHROPIC_API_KEY: 'anthropic-test',
};
test('unknown providers and missing settings never select a different account', () => {
  for (const env of [
    { ...multiEnv, NAVI_T1_PROVIDER: 'other' },
    { ...multiEnv, NAVI_T1_PROVIDER: 'gemini', GEMINI_API_KEY: '' },
    { ...multiEnv, NAVI_T1_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: '' },
    { NAVI_T1_PROVIDER: 'gemini' },
  ])
    assert.throws(() => teamModel(env));
});
test('switching providers at the same model name and price requires separate consent', (t) => {
  const { n } = fixture(t, async () => answer);
  for (const provider of ['openai', 'gemini', 'anthropic']) {
    const model = teamModel({ ...multiEnv, NAVI_T1_PROVIDER: provider })!;
    const a = new TeamActivity(n, project, agent, { channel, limit: 3, token, model });
    a.bind('independent');
    assert.equal(a.view().pricing!.provider, provider);
    assert.equal(a.view().enabled, false);
    a.set(true);
  }
});
for (const provider of ['gemini', 'anthropic']) {
  test(provider + ' uses one public turn and accounts for partial, hidden and blocked output', async (t) => {
    const { n } = fixture(t, async () => answer);
    const m = teamModel({ ...multiEnv, NAVI_T1_PROVIDER: provider })!;
    const prompt = teamPrompt(n, project, agent, question)!;
    let phase = 'ok';
    const controller = new AbortController();
    const bills: number[] = [];
    t.mock.method(globalThis, 'fetch', async (url: string, opts: RequestInit) => {
      assert.equal(opts.redirect, 'error');
      assert(opts.signal);
      const header = new Headers(opts.headers);
      const body = JSON.parse(String(opts.body));
      assert.equal(body.tools, undefined);
      assert(!JSON.stringify(body).includes('秘密の設定'));
      if (provider === 'gemini') {
        assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/models/fixture:generateContent');
        assert.equal(header.get('x-goog-api-key'), 'gemini-test');
        assert.equal(body.generationConfig.maxOutputTokens, 384);
        assert.deepEqual(body.contents, [{ role: 'user', parts: [{ text: prompt.input }] }]);
        return Response.json({
          usageMetadata:
            phase === 'unknown'
              ? undefined
              : { promptTokenCount: 120, totalTokenCount: 160, thoughtsTokenCount: 15 },
          candidates: [
            {
              finishReason: phase === 'partial' ? 'MAX_TOKENS' : 'STOP',
              content: {
                parts: [
                  { text: 'hidden', thought: true },
                  phase === 'tool' ? { functionCall: { name: 'bad' } } : { text: answer },
                ],
              },
            },
          ],
        });
      }
      assert.equal(url, 'https://api.anthropic.com/v1/messages');
      assert.equal(header.get('x-api-key'), 'anthropic-test');
      assert.equal(header.get('anthropic-version'), '2023-06-01');
      assert.equal(body.max_tokens, 384);
      assert.equal(body.system, prompt.instructions);
      assert.deepEqual(body.messages, [{ role: 'user', content: prompt.input }]);
      return Response.json({
        stop_reason: phase === 'partial' ? 'max_tokens' : 'end_turn',
        content: [{ type: phase === 'tool' ? 'tool_use' : 'text', text: answer }],
        usage: phase === 'unknown' ? undefined : { input_tokens: 120, output_tokens: 40 },
      });
    });
    const run = () => infer(m, prompt, controller.signal, (_i, _o, price) => bills.push(price));
    assert.equal(await run(), answer);
    for (phase of ['partial', 'tool', 'unknown']) await assert.rejects(run());
    assert.deepEqual(bills, [200, 200, 200]);
    controller.abort();
    assert.equal(await run(), undefined);
  });
}

test('OpenAI reasoning effort is explicit, scoped to model consent, and sent without changing the cap', async (t) => {
  const env = {
    OPENAI_API_KEY: 'fixture',
    NAVI_T1_MODEL: 'gpt-6.3-astra',
    NAVI_T1_INPUT_RATE: '10000',
    NAVI_T1_OUTPUT_RATE: '40000',
    NAVI_T1_DAILY_MICROS: '100000',
  };
  const { n } = fixture(t, async () => answer);
  const build = (effort: string) => teamModel({ ...env, NAVI_T1_REASONING_EFFORT: effort })!;
  assert.throws(() => build('unknown'));
  assert.throws(() =>
    teamModel({
      ...env,
      NAVI_T1_REASONING_EFFORT: 'low',
      NAVI_T1_PROVIDER: 'gemini',
      GEMINI_API_KEY: 'fixture',
    }),
  );
  const open = (model: TeamModel) => {
    const a = new TeamActivity(n, project, agent, { model, channel, token, limit: 3 });
    a.bind('test-effort');
    return a;
  };
  const low = build('low');
  open(low).set(true);
  assert.equal(open(low).view().enabled, true);
  assert.equal(open(build('medium')).view().enabled, false);
  assert.equal(open(teamModel(env)!).view().enabled, false);
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const req = JSON.parse(String(init.body));
    assert.deepEqual(req.reasoning, { effort: 'low' });
    assert.equal(req.max_output_tokens, 384);
    return Response.json({
      status: 'completed',
      usage: { input_tokens: 80, output_tokens: 50 },
      output: [{ content: [{ type: 'output_text', text: answer }] }],
    });
  });
  assert.equal(
    await infer(low, teamPrompt(n, project, agent, question)!, new AbortController().signal, () => {}),
    answer,
  );
});

test('respect conversational opt-outs before sending to a model, but keep invitations to listen', (t) => {
  const { n } = fixture(t, async () => answer);
  const request = (body: string) => teamPrompt(n, project, agent, '@navi #AI ' + body);
  for (const body of [
    '返信はしなくていいよ',
    '返事はいらないよ',
    'レス不要です',
    '反応しないでね',
    '返信は、不要です',
    '返事なしでお願いします',
    '返信しなくて大丈夫です',
    '返答は要りません',
    '読むだけで大丈夫です',
    '今はそっとしておいて',
    '返信しなくてもいいです',
  ]) {
    assert.equal(request(body), undefined, body);
  }
  for (const body of [
    '解決策はいらないから話を聞いてほしい',
    '返信は明日でもいい？',
    'ワイヤレス不要で使える？',
    '資料を読むだけで大丈夫ですか？',
  ]) {
    assert.equal(request(body)?.input, body);
  }
  assert.match(request('お祝いして')!.instructions, /傾聴/);
});

test('a quoted label does not cancel a question or override a real opt-out', (t) => {
  const { n } = fixture(t, async () => answer);
  const prompt = (s: string) => teamPrompt(n, project, agent, '@navi #AI ' + s);
  const label = '通知の「返信不要」という表示は分かりやすい？';
  assert.equal(prompt(label)?.input, label);
  for (const s of [
    label + ' 返信不要',
    label + ' オフレコ',
    '「返信不要」だって',
    '「秘密鍵」の表記について',
    '「返信不要」のボタン。今はそっとしておいて',
  ])
    assert.equal(prompt(s), undefined);
});

test('larger input and reasoning budgets require fresh consent and preserve content checks', async (t) => {
  const { n } = fixture(t, async () => answer);
  const env = {
    OPENAI_API_KEY: 'fixture',
    NAVI_T1_MODEL: 'gpt-6-luna',
    NAVI_T1_INPUT_RATE: '125',
    NAVI_T1_OUTPUT_RATE: '500',
    NAVI_T1_DAILY_MICROS: '6000',
  };
  const base = teamModel(env)!;
  const extended = teamModel({ ...env, NAVI_T1_INPUT_CHARS: '1800' })!;
  const large = teamModel({ ...env, NAVI_T1_INPUT_CHARS: '1800', NAVI_T1_OUTPUT_TOKENS: '8192' })!;
  const open = (model: TeamModel) => {
    const a = new TeamActivity(n, project, agent, { model, channel, token, limit: 3 });
    a.bind('size');
    return a;
  };
  open(base).set(true);
  assert.equal(open(extended).view().enabled, false);
  open(extended).set(true);
  assert.equal(open(large).view().enabled, false);
  assert.equal(terms(base).run, 704);
  assert.equal(terms(large).run, 5120);
  assert.throws(() => terms({ ...large, daily: 5119 }));
  assert.throws(() => terms({ ...large, provider: 'gemini' }));
  assert.throws(() => terms({ ...large, outputTokens: 999999 }));
  assert.throws(() => terms({ ...large, inputChars: 1801 }));
  const text = '会議'.repeat(900);
  const prompt = (body: string, m: TeamModel) => teamPrompt(n, project, agent, '@navi #AI ' + body, m);
  assert(!prompt(text, base));
  assert(!prompt(text + '。', large));
  assert(!prompt(text.slice(0, 1700) + '外部送信禁止', large));
  const long = prompt(text, large)!;
  assert.equal(long.input, text);
  const signal = new AbortController().signal;
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    requests++;
    const body = JSON.parse(String(init.body));
    assert.equal(body.max_output_tokens, 8192);
    assert.equal(body.input, text);
    return Response.json({
      status: 'completed',
      usage: { input_tokens: 2000, output_tokens: 3000 },
      output: [{ content: [{ type: 'output_text', text: requests === 1 ? answer : 'あ'.repeat(201) }] }],
    });
  });
  assert.equal(await infer(base, long, signal, () => {}), undefined);
  assert.equal(await infer(large, long, signal, (i, o, c) => assert.equal(c, 1750)), answer);
  assert.equal(await infer(large, long, signal, () => {}), undefined);
  assert.equal(requests, 2);
});
