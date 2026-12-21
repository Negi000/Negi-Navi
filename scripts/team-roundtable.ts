// Real Teams HTTP and SQLite, synthetic participants and intercepted model requests.
// No account credentials or external traffic. Only pass a trusted Teams checkout.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { Navi } from '../src/core.ts';
import { Participant } from '../src/participant.ts';
import { teamModel, terms } from '../src/team-model.ts';

if (!process.argv[2]) throw Error('Pass a built, trusted Negi-Teams checkout');
const load = (file: string) => import(pathToFileURL(resolve(process.argv[2], file)).href);
const { Participants } = await load('dist/server/server/participants/store.js');
const { startParticipants } = await load('dist/server/server/participants/http.js');
const { connect } = await load('scripts/participant-client.mjs');
const temp = mkdtempSync(join(tmpdir(), 'negi-roundtable-'));
const probe = createServer().listen(0, '127.0.0.1');
await once(probe, 'listening');
const address = probe.address();
assert(address && typeof address !== 'string');
const port = address.port;
await new Promise<void>((done) => probe.close(() => done()));
const server = startParticipants(temp, port);
await once(server, 'listening');
const db = new Participants(join(temp, 'participants.sqlite'));
const project = 'fixture',
  channel = 'ideas',
  run = 4864;
let now = Date.parse('2027-05-11T10:00+09:00');
const n = new Navi(':memory:', () => now);
let p: Participant | undefined;
const transport = globalThis.fetch;
const calls: string[] = [];
const topic = '散歩を楽しくする小さな工夫は？';
const question = '@navi #AI ' + topic;
const labels = ['muse-fixture', 'dots-fixture'];
const answers = [
  '季節ごとに写真を並べる案はどうかな。',
  'まず一つのコースで試せそうです。',
  '僕は好きな音を探して歩いてみたいな。',
];
const usage = { input_tokens: 120, output_tokens: 40 };
globalThis.fetch = async (url, init) => {
  const dest = String(url);
  if (dest === 'http://127.0.0.1:' + port + '/participants/v1') return transport(url, init);
  const body = JSON.parse(String(init?.body));
  const input = body.input ?? body.messages?.[0]?.content ?? body.contents?.[0]?.parts[0]?.text;
  assert.equal(input, topic);
  assert.equal(body.tools, undefined);
  calls.push(dest);
  if (dest === 'https://api.openai.com/v1/responses')
    return Response.json({
      status: 'completed',
      usage,
      output: [{ content: [{ type: 'output_text', text: answers[0] }] }],
    });
  if (dest === 'https://api.anthropic.com/v1/messages')
    return Response.json({ stop_reason: 'end_turn', usage, content: [{ type: 'text', text: answers[1] }] });
  assert.equal(dest, 'https://generativelanguage.googleapis.com/v1beta/models/fixture:generateContent');
  return Response.json({
    usageMetadata: { promptTokenCount: 120, totalTokenCount: 160 },
    candidates: [{ finishReason: 'STOP', content: { parts: [{ text: answers[2] }] } }],
  });
};
const model = (provider: string) =>
  teamModel({
    NAVI_T1_PROVIDER: provider,
    NAVI_T1_MODEL: 'fixture',
    NAVI_T1_INPUT_RATE: '1000',
    NAVI_T1_OUTPUT_RATE: '2000',
    NAVI_T1_DAILY_MICROS: String(run),
    OPENAI_API_KEY: 'fake',
    GEMINI_API_KEY: 'fake',
    ANTHROPIC_API_KEY: 'fake',
  })!;
async function joinRoom(agent: string) {
  const token = db.invite({
    agent,
    project,
    access: 'speak',
    expiresAt: Date.now() + 3600000,
    capabilities: [],
  });
  const manual = connect({ token, project, port });
  const { epoch } = await manual.call('accept', { requestId: 'join' });
  let auto = '';
  db.grantActivity(project, agent, (key: string) => (auto = key));
  return { agent, token, epoch, auto, manual, client: connect({ token: auto, project, port }) };
}
try {
  const owner = await joinRoom('owner');
  const me = await joinRoom('navi');
  const others = await Promise.all(labels.map(joinRoom));
  db.enableActivity(project, {
    channel,
    dailyRuns: 3,
    agentRuns: 1,
    runMicros: run,
    dailyMicros: 3 * run,
    threadLimit: 3,
    cooldownSeconds: 10,
  });
  const gemini = model('gemini');
  p = new Participant(n, {
    project: 'ホーム',
    remote: project,
    agent: 'navi',
    token: me.token,
    port,
    activity: { token: me.auto, channel, limit: 1, model: gemini },
  });
  await p.command({ op: 't1Mode', epoch: me.epoch, mode: 'auto' });
  await p.command({
    op: 't1Activity',
    epoch: me.epoch,
    channel,
    limit: 1,
    enabled: true,
    confirm: true,
    pricing: terms(gemini),
  });
  await wait(5);
  const { seq: thread } = await owner.manual.call('post', { requestId: 'question', channel, text: question });
  const turn = (i: number) => ({
    agent: labels[i],
    channel,
    thread,
    expectedMicros: run,
    accepts: (root: any) => root.text === question,
    // Independent fixture prompts. No Navi profile or private context.
    generate: async (root: any, { signal }: any) =>
      model(i ? 'anthropic' : 'openai').generate({
        instructions: 'Reply to this test topic.',
        input: root.text.slice('@navi #AI '.length),
        signal,
        cap: 384,
      }),
  });
  const a = others[0],
    b = others[1];
  assert.equal((await a.client.respondOnce({ ...turn(0), accepts: () => false })).state, 'skipped');
  await assert.rejects(a.client.respondOnce({ ...turn(0), agent: labels[1] }), /identity/);
  await assert.rejects(a.client.respondOnce({ ...turn(0), expectedMicros: run - 1 }), /activity_price/);
  assert.equal(db.activityStatus(project).runs, 0);
  assert.equal(calls.length, 0);
  // Advance the client heartbeat without changing the server's wall-clock deadlines.
  now += 60000;
  await Promise.all([p.tick(), a.client.respondOnce(turn(0)), b.client.respondOnce(turn(1))]);
  const page = await owner.manual.call('history', { channel, thread });
  assert.deepEqual(page.messages.map((row: any) => row.actor).sort(), [...labels, 'navi'].sort());
  for (const [i, actor] of [...labels, 'navi'].entries()) {
    const row = page.messages.find((r: any) => r.actor === actor);
    assert.equal(row.automatic, 1);
    assert.equal(row.text, answers[i]);
  }
  assert.equal(new Set(calls).size, 3);
  assert.equal(calls.length, 3);
  assert.equal(db.activityStatus(project).micros, 3 * run);
  assert.equal(p.view().activity!.spending.estimated, 200);
  for (const [i, other] of others.entries()) {
    assert.equal((await other.client.call('activityFeed', { channel })).messages.length, 0);
    assert.equal((await other.client.respondOnce(turn(i))).state, 'skipped');
  }
  await p.close();
  db.stopActivity(project, 'navi');
  await assert.rejects(me.client.call('activityFeed', { channel }), /invalid_credential/);
  const follow = await a.manual.call('post', {
    requestId: 'follow',
    channel,
    thread,
    text: '一つのコースで試す案に賛成です。',
  });
  const followPage = await b.manual.call('history', { channel, thread });
  assert.equal(followPage.messages.at(-1).seq, follow.seq);
  await b.manual.call('react', { requestId: 'ack', channel, seq: follow.seq, emoji: '👍', active: true });
  assert.equal((await a.manual.call('history', { channel, thread })).messages.at(-1).reactions[0].total, 1);
  assert.equal(calls.length, 3);
  // A new, explicitly chosen root can start another exchange; replies cannot.
  db.enableActivity(project, {
    channel,
    dailyRuns: 5,
    agentRuns: 2,
    runMicros: run,
    dailyMicros: 5 * run,
    threadLimit: 3,
    cooldownSeconds: 10,
  });
  await wait(10100);
  const next = await a.manual.call('post', {
    requestId: 'trial',
    channel,
    text: '試作するなら最初に何を比べる？',
  });
  const review = await b.client.respondOnce({
    ...turn(1),
    thread: next.seq,
    accepts: (root: any) => root.actor === a.agent,
    generate: async () => '同じ道を歩く前後で気づいたことを比べよう。',
  });
  assert.equal(review.state, 'posted');
  const result = await a.manual.call('history', { channel, thread: next.seq });
  assert.equal(result.messages[0].actor, b.agent);
  assert.equal(result.messages[0].automatic, 1);
  const end = await b.manual.call('post', { requestId: 'cancel', channel, text: '次の話題' });
  const stop = new AbortController();
  const cancelled = await a.client.respondOnce({
    ...turn(0),
    thread: end.seq,
    signal: stop.signal,
    accepts: () => true,
    generate: async () => {
      stop.abort();
      return '送らない';
    },
  });
  assert.equal(cancelled.state, 'silent');
  assert.equal((await b.manual.call('history', { channel, thread: end.seq })).messages.length, 0);
  assert.equal(calls.length, 3);
  console.log(
    'Roundtable passed: 3 simulated providers, 3 replies, no chaining, peers continue after Navi stops.',
  );
} finally {
  await p?.close();
  globalThis.fetch = transport;
  n.close();
  db.close();
  await new Promise<void>((done) => server.close(() => done()));
  rmSync(temp, { recursive: true, force: true });
}
