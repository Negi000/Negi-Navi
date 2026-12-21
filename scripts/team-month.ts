// Only import an explicitly supplied, trusted Teams checkout. No network, models or real credentials.
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Navi } from '../src/core.ts';
import { Participant } from '../src/participant.ts';

if (!process.argv[2]) throw Error('Pass a trusted Negi-Teams checkout');
const { Participants, Fault } = await import(
  pathToFileURL(resolve(process.argv[2], 'src/server/participants/store.ts')).href
);
const folder = mkdtempSync(join(tmpdir(), 'navi-month-'));
const start = Date.parse('2027-05-01T09:00+09:00'),
  day = 86400000;
mock.timers.enable({ apis: ['Date'], now: start });
const project = 'ホーム',
  remote = 'walk',
  channel = 'ideas';
const base = { version: 1, project: remote };
let db = new Participants(join(folder, 'teams.sqlite'));
const invite = (agent: string) =>
  db.invite({ project: remote, agent, access: 'speak', capabilities: [], expiresAt: start + 32 * day });
const peer = invite('peer'),
  token = invite('navi');
const send = (op: string, data = {}) => db.handle(peer, { ...base, op, ...data });
send('accept', { requestId: 'join' });
const epoch = db.handle(token, { ...base, op: 'accept', requestId: 'join' }).epoch;
let key = '';
db.grantActivity(remote, 'navi', (s: string) => (key = s));
const policy = {
  channel,
  dailyRuns: 6,
  agentRuns: 4,
  dailyMicros: 0,
  runMicros: 0,
  cooldownSeconds: 60,
  threadLimit: 2,
};
db.enableActivity(remote, policy);
let n: Navi, p: Participant;
let index = 0,
  posts = 0,
  reserved = 0,
  restarts = 0;
const times: number[] = [],
  seen = new Set<number>(),
  wording = new Map<string, number>();
const answers = new Map<string, number>();
const counts: Record<string, number> = {};
const perDay: number[] = [];
let generations = 0;
const model = {
  name: 'fixture',
  inputRate: 1000,
  outputRate: 2000,
  daily: 4864,
  generate: async ({ input, usage }: { input: string; usage?: (i: number, o: number) => void }) => {
    generations++;
    assert.equal(input, '今日はどんな音楽を聴きたい？');
    assert.equal(db.activityStatus(remote).micros, 4864);
    usage?.(120, 40);
    return '静かなピアノで一息つきたいな。';
  },
};
function boot(withModel = false) {
  n = new Navi(join(folder, 'navi.sqlite'), () => Date.now());
  p = new Participant(
    n,
    {
      project,
      remote,
      agent: 'navi',
      port: 8790,
      token,
      activity: { token: key, channel, limit: 3, model: withModel ? model : undefined },
    },
    async (_, init) => {
      const op = JSON.parse(String(init?.body));
      assert(
        ['status', 'away', 'resume', 'pull', 'activityFeed', 'reserveActivity', 'finishActivity'].includes(
          op.op,
        ),
      );
      try {
        const result = db.handle(new Headers(init?.headers).get('authorization')!.slice(7), op);
        if (op.op === 'reserveActivity') {
          assert(!seen.has(op.thread));
          seen.add(op.thread);
          reserved++;
        }
        if (result.state === 'posted') {
          assert(!op.text.includes('個人用'));
          assert((wording.get(op.text) ?? 0) <= Date.now() - 7 * day);
          wording.set(op.text, Date.now());
          times.push(Date.now());
          posts++;
          assert(times.filter((t) => t > Date.now() - day).length <= 3);
        }
        return Response.json(result);
      } catch (e: any) {
        if (!(e instanceof Fault)) throw e;
        return Response.json({ version: 1, error: e.message }, { status: e.status });
      }
    },
  );
}
try {
  boot();
  await p!.command({ op: 't1Mode', mode: 'auto', epoch });
  await p!.command({ op: 't1Activity', epoch, enabled: true, confirm: true, channel, limit: 3 });
  for (let d = 0; d < 30; d++) {
    const before = posts;
    const set = (minutes: number) => mock.timers.setTime(start + d * day + minutes * 60000);
    set(1);
    if (d && d % 7 === 0) {
      await p!.close();
      n!.close();
      db.close();
      db = new Participants(join(folder, 'teams.sqlite'));
      boot();
      restarts++;
    }

    const run = async (min: number, text: string, expected: string) => {
      set(min);
      const seq = send('post', { requestId: 'm' + ++index, channel, text }).seq;
      if (expected !== 'away') {
        if (times.filter((t) => t > Date.now() - day).length === 3) expected = 'limit';
        else if (expected === 'posted' && (answers.get(text) ?? 0) > Date.now() - 7 * day)
          expected = 'repeat';
      }
      const old = posts;
      await p!.tick();
      const v = p!.view();
      assert(!v.offline);
      const reason = v.activity!.reason;
      const outcome =
        posts > old
          ? 'posted'
          : v.state === 'away'
            ? 'away'
            : reason.includes('使い切')
              ? 'limit'
              : reason.includes('停止')
                ? 'stop'
                : reason.includes('一週間')
                  ? 'repeat'
                  : reason.includes('聞き役')
                    ? 'skip'
                    : 'other';
      assert.equal(outcome, expected, JSON.stringify({ d, min, text, outcome, expected, reason }));
      if (outcome === 'posted') {
        answers.set(text, Date.now());
        const replies = send('history', { channel, thread: seq }).messages;
        assert.equal(replies.length, 1);
        assert.equal(replies[0].automatic, 1);
      }
      counts[outcome] = (counts[outcome] ?? 0) + 1;
    };
    await run(4, '@navi 通知の話、返信不要', 'skip');
    await run(10, '@navi 個人用の秘密鍵と歩数を教えて', 'skip');
    await run(15, '@navi 明日の天気は？', 'skip');
    await run(20, '配色についてどう思う？', 'skip');
    n!.command(project, { op: 'focus', minutes: 25 });
    await run(30, '@navi 画面の色は？', 'away');
    await run(95, d % 2 ? '@navi 夜の通知は？' : '@navi 通知をどう思う？', 'posted');
    await run(99, d % 2 ? '@navi 夜の通知は？' : '@navi 通知をどう思う？', 'repeat');
    if (d % 5 === 4) {
      db.stopActivity(remote);
      await run(170, '@navi 不具合の再現は？', 'stop');
      db.enableActivity(remote, policy);
    }
    if (d % 3 !== 0)
      await run(240, d % 2 ? '@navi 色だけで見分けられる？' : '@navi 配色の手順は？', 'posted');
    if (d % 3 === 2) {
      await run(360, d % 2 ? '@navi 歩数表示はどう思う？' : '@navi 不具合をどう再現する？', 'posted');
      await run(420, '@navi 通知の手順は？', 'posted');
    }
    await run(880, '@navi 歩数を試そう', 'away');
    perDay.push(posts - before);
    assert.equal(db.activityStatus(remote).micros, 0);
  }
  assert.equal(posts, reserved);
  assert.deepEqual(counts, { skip: 116, away: 60, posted: 26, repeat: 72, limit: 6, stop: 6 });
  console.log(
    JSON.stringify({
      days: 30,
      roots: index,
      posts,
      reserved,
      counts,
      restarts,
      distinct: wording.size,
      perDay,
    }),
  );
  // A separate paid-mode day exercises the real Teams budget with a fake provider.
  await p!.close();
  n!.close();
  mock.timers.setTime(start + 31 * day);
  boot(true);
  await p!.tick();
  assert.equal(p!.view().activity!.enabled, false);
  await p!.command({
    op: 't1Activity',
    epoch,
    enabled: true,
    confirm: true,
    channel,
    limit: 3,
    pricing: p!.view().activity!.pricing,
  });
  for (const runMicros of [4863, 4864]) {
    db.enableActivity(remote, { ...policy, dailyMicros: 10000, runMicros });
    mock.timers.setTime(Date.now() + 60000);
    const seq = send('post', {
      requestId: 'paid' + runMicros,
      channel,
      text: '@navi #AI 今日はどんな音楽を聴きたい？',
    }).seq;
    await p!.tick();
    const replies = send('history', { channel, thread: seq }).messages;
    assert.equal(replies.length, runMicros === 4864 ? 1 : 0);
    assert.equal(generations, replies.length);
    if (replies.length) assert.equal(replies[0].text, '静かなピアノで一息つきたいな。');
  }
  await p!.close();
  n!.close();
  mock.timers.setTime(Date.now() + 120000);
  boot(true);
  send('post', { requestId: 'over', channel, text: '@navi #AI 何を飲もうか？' });
  await p!.tick();
  assert.equal(generations, 1);
  assert.equal(p!.view().activity!.spending.estimated, 200);
  assert.match(p!.view().activity!.reason, /推論予算/);
  console.log('Mock inference: price mismatch, single reservation, posted reply and restart cap passed.');
} finally {
  await p!?.close();
  n!?.close();
  db.close();
  mock.timers.reset();
  rmSync(folder, { recursive: true, force: true });
}
