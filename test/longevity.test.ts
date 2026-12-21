import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { Navi } from '../src/core.ts';
import { Mobile } from '../src/mobile.ts';
import { resting, decisions } from '../src/policy.ts';
import { pairActivity, receiveActivity } from '../src/activity.ts';
import { sparkView } from '../src/sparks.ts';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
const p = '相棒',
  minute = 60000,
  day = 1440 * minute;
function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'long-')),
    db = join(dir, 'n.sqlite');
  let now = Date.parse('2027-01-01T10:00:00+09:00');
  const clock = () => now;
  const n = new Navi(db, clock);
  t.after(() => {
    n.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const advance = (ms: number) => (now += ms);
  function request(core = n) {
    const id = core.enqueue(p, 'レビュー', 'task' + now);
    core.snapshot(p, id, {
      schema: 'negi-navi-status/1',
      key: 'review',
      observedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 2 * minute).toISOString(),
    });
    core.tick();
    return core.row('SELECT * FROM events WHERE origin=?', 'task-' + id);
  }
  return { n, db, clock, advance, request };
}
test('explicit project style survives repeated soft hints and a temporary override', async (t) => {
  const { n, advance } = setup(t);
  await n.chat(p, 'この案件では番号付きで');
  await n.chat(p, '今日は短く答えて');
  for (let i = 0; i < 3; i++) await n.chat(p, '短めの回答だと助かる');
  assert.equal(n.effective(p).style, 'brief');
  advance(day);
  assert.equal(n.effective(p).style, 'steps');
  const candidate = n.row('SELECT id FROM candidates WHERE project=?', p);
  n.command(p, { op: 'keep', id: candidate.id });
  assert.equal(n.effective(p).style, 'brief');
});
test('greetings do not signal exhaustion; a real rest survives dense chat until its time boundary', async (t) => {
  const { n, advance } = setup(t);
  for (const text of ['お疲れさま', '今日もお疲れ様でした！', '今は忙しくない']) {
    await n.chat(p, text);
    assert.equal(resting(n, p), false, text);
  }
  await n.chat(p, 'お疲れさま。今日はもう休む');
  for (let i = 0; i < 70; i++) await n.chat(p, 'うん');
  advance(360 * minute - 1);
  assert.equal(resting(n, p), true);
  advance(1);
  assert.equal(resting(n, p), false);
});
test('conversation and autonomous actions agree on explicit rest and listening', async (t) => {
  const { n, request, advance } = setup(t);
  for (const text of ['今日はおしまい', '今日は休む', '今日はもう休む', '話を聞いて', '今日はつらい']) {
    await n.chat(p, text);
    assert.equal(request().sent, null, text);
    advance(day);
  }
});
test('midnight resets the count but not the cooldown shown in growth', (t) => {
  const { n, request, advance } = setup(t);
  n.command(p, { op: 'profile', profile: { ...n.profile(), quietStart: 0, quietEnd: 0 } });
  advance((13 * 60 + 58) * minute);
  assert.ok(request().sent);
  advance(4 * minute);
  assert.equal(request().sent, null);
  assert.match(decisions(n, p).reason, /通知間隔/);
});
async function sentIdea(t: TestContext) {
  const f = setup(t),
    { n, advance } = f;
  const target = { host: 'mock.invalid', send: async () => 200 };
  const mobile = new Mobile(n, target);
  for (const op of ['mobileCreate', 'mobileTest', 'mobileEnable']) await mobile.command(p, { op });
  n.capture(p, 'メモ', '本人', '相棒の育成ゲーム');
  advance(minute);
  receiveActivity(n, pairActivity(n, p), { prompts: ['散歩でポイントを集められたら便利'] });
  advance(31 * minute);
  n.tick();
  await mobile.pump();
  const s = sparkView(n, p)[0];
  assert.ok(s && !s.prepared);
  assert.equal(n.row('SELECT state FROM deliveries WHERE event=?', s.id).state, 'accepted');
  n.command(p, { op: 'clearInbox' });
  assert.equal(n.row('SELECT count(*) n FROM events WHERE id=?', s.id).n, 0);
  return f;
}
test('deleting a delivered source and rebooting cannot replenish the daily quota', async (t) => {
  const { n, advance, request, db, clock } = await sentIdea(t);
  n.command(p, { op: 'profile', profile: { ...n.profile(), daily: 1 } });
  advance(40 * minute);
  const other = new Navi(db, clock);
  try {
    assert.equal(request(other).sent, null);
    advance(day);
    assert.ok(request(other).sent);
  } finally {
    other.close();
  }
});
test('removing an idea cannot trigger a second mobile interruption within two hours', async (t) => {
  const { n, advance, request } = await sentIdea(t);
  advance(30 * minute);
  assert.ok(request().sent);
  let calls = 0;
  const mobile = new Mobile(n, {
    host: 'mock.invalid',
    send: async () => {
      calls++;
      return 200;
    },
  });
  await mobile.pump();
  assert.equal(calls, 0);
});
test('one year of live night slots: focus, opt-out, duplicates, restart and mobile limits', async (t) => {
  const { n, db, advance, clock } = setup(t);
  let asks = 0,
    judges = 0,
    pushes = 0;
  const engine = {
    project: p,
    judge: async () => {
      judges++;
      return 0.91;
    },
    ask: async () => {
      asks++;
      return JSON.stringify({
        hypothesis: '歩数で育つだろうか',
        trial: '歩数の前後を比べる',
        success: '成長の差が一度出る',
      });
    },
  };
  const target = {
    host: 'mock.invalid',
    send: async () => {
      pushes++;
      return 200;
    },
  };
  const m = new Mobile(n, target);
  for (const op of ['mobileCreate', 'mobileTest', 'mobileEnable']) await m.command(p, { op });
  pushes = 0;
  n.capture(p, 'メモ', '本人', '相棒が少しずつ育つゲームを作りたい');
  const epoch = clock();
  for (let month = 1; month <= 12; month++) {
    const boundary = epoch + month * 31 * day - 7 * 60 * minute;
    advance(boundary - clock() - 60 * minute);
    await n.chat(p, '歩数表示を実装した');
    if (month % 3 === 1) n.command(p, { op: 'focus', minutes: 120 });
    if (month % 3 === 2) n.command(p, { op: 'pauseLearning' });
    advance(60 * minute);
    const prev = asks,
      prevPush = pushes;
    n.nightEngine = engine;
    n.tick();
    await Promise.all([n.think(), n.think()]);
    const other = new Navi(db, clock);
    try {
      other.nightEngine = engine;
      other.tick();
      await other.think();
    } finally {
      other.close();
    }
    assert.equal(asks - prev, month % 3 === 0 ? 1 : 0, 'month ' + month);
    if (month % 3 === 2) n.command(p, { op: 'resumeLearning' });
    advance(7 * 60 * minute);
    n.tick();
    await m.pump();
    await m.pump();
    assert.ok(pushes - prevPush <= 1);
    for (const s of sparkView(n, p)) if (s.state === 'open') n.command(p, { op: 'sparkSave', id: s.id });
    n.capture(p, 'メモ', '本人', '育成ゲームを作りたい 試作' + month);
  }
  assert.equal(asks, 4);
  assert.equal(judges, 4);
  assert.ok(pushes > 0);
});

test('a year of changing support preferences stays project-local and expires', async (t) => {
  const { n, advance } = setup(t);
  const styles = ['listen', 'plan', 'cheer'];
  const projects = [p, '日誌'];
  const votes: string[][] = [[], []];
  let seed = 160;
  function random(limit: number) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * limit);
  }
  for (let i = 0; i < 365; i++) {
    const k = random(2);
    const project = projects[k];
    const { id } = await n.chat(project, '保存機能で詰まった');
    const style = styles[(Math.floor(i / 23) + k + (random(4) === 0 ? 1 : 0)) % 3];
    if (i % 3 === 0) n.command(project, { op: 'support', id, style: 'listen' });
    n.command(project, { op: 'support', id, style });
    votes[k].push(style);
    for (const [j, name] of projects.entries()) {
      const recent = votes[j].slice(-5);
      const threshold = Math.max(2, Math.floor(recent.length / 2) + 1);
      const expected = styles.find((s) => recent.filter((v) => v === s).length >= threshold);
      assert.equal(n.relationship(name).style, expected ?? null, name + ' day ' + i);
    }
    advance(day);
  }
  advance(90 * day);
  for (const name of projects) assert.equal(n.relationship(name).days.length, 0);
});
