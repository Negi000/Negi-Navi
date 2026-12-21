import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { Navi } from '../src/core.ts';
import { pairActivity, receiveActivity } from '../src/activity.ts';
import { Mobile } from '../src/mobile.ts';
const p = '散歩',
  idea = '散歩した分だけ相棒の見た目が変わったら面白そう',
  done = '散歩の歩数表示を実装した';
function setup(t: TestContext) {
  let now = Date.parse('2026-05-06T10:00:00+09:00');
  const n = new Navi(
    ':memory:',
    () => now,
    async () => {
      throw Error('unexpected provider');
    },
  );
  t.after(() => n.close());
  const memory = (version = 0) =>
    n.command(p, {
      op: 'memory',
      kind: '好み',
      name: '遊び方',
      value: version ? 'パズルが好き' : '小さな相棒を育てるゲームが好き',
      version,
    });
  memory();
  receiveActivity(n, pairActivity(n, p), { prompts: [idea] });
  const step = (m: number) => {
    now += m * 60000;
    n.tick();
    return n.view(p);
  };
  const report = (stage: string) => {
    const id = n.enqueue(p, '依頼' + stage, stage);
    n.run('INSERT INTO tracking(task) VALUES(?)', id);
    n.run("INSERT INTO reports(task,stage,body,at,seq) VALUES(?,?,'開発',?,1)", id, stage, now);
    n.run(
      "INSERT INTO events(project,origin,body,due,expires) VALUES(?,?,'開発',?,?)",
      p,
      'report-' + id,
      now,
      now + 3600000,
    );
    return 'report-' + id;
  };
  return { n, step, memory, report };
}
test('memory alone prepares; only relevant new progress raises the same draft once', async (t) => {
  const { n, step } = setup(t);
  const sent: string[] = [];
  const m = new Mobile(n, {
    host: 'fake.invalid',
    send: async (_, body) => {
      sent.push(body);
      return 200;
    },
  });
  for (const op of ['mobileCreate', 'mobileTest', 'mobileEnable']) await m.command(p, { op });
  sent.length = 0;
  const v = step(31),
    s = v.sparks[0];
  assert.ok(s.prepared && s.trial);
  assert.equal(v.events.length, 0);
  await m.pump();
  assert.equal(sent.length, 0);
  assert.equal(step(80).events.length, 0);
  await n.chat('別案件', done);
  await n.chat(p, 'カメラを調べた');
  assert.equal(step(30).events.length, 0);
  await n.chat(p, done);
  assert.equal(step(1).events.length, 0);
  const raised = step(21);
  assert.equal(raised.events[0].id, s.id);
  assert.equal(raised.sparks[0].prepared, false);
  assert.equal(raised.sparks[0].reason.length, 2);
  await m.pump();
  step(40);
  await m.pump();
  assert.equal(sent.length, 1);
  assert.equal(n.row("SELECT count(*) n FROM events WHERE origin='spark'").n, 1);
});
test('edited evidence and rated drafts cannot be surfaced by later work', async (t) => {
  for (const edited of [true, false]) {
    const { n, step, memory } = setup(t);
    const s = step(31).sparks[0];
    if (edited) memory(1);
    else n.command(p, { op: 'timing', id: s.id, rating: 'later' });
    step(1);
    await n.chat(p, done);
    assert.equal(step(30).events.length, 0);
  }
});
test('urgent consultation comes before completion and leaves the idea private', async (t) => {
  const { n, step, report } = setup(t);
  await n.chat(p, done);
  step(29);
  report('done');
  const ask = report('ask');
  const v = step(2);
  assert.equal(v.events.find((e) => e.sent)?.origin, ask);
  assert.equal(v.sparks[0].prepared, true);
  assert.match(v.sparks[0].decision, /開発/);
});
test('active work and the daily cap allow a private trial with no notification', async (t) => {
  for (const busy of [true, false]) {
    const { n, step } = setup(t);
    await n.chat(p, done);
    step(29);
    if (busy) {
      const id = n.enqueue(p, '開発', 'working');
      n.snapshot(p, id, {
        schema: 'negi-navi-status/1',
        key: 'working',
        observedAt: new Date(n.now()).toISOString(),
        expiresAt: new Date(n.now() + 2 * 60000).toISOString(),
      });
    } else {
      n.command(p, { op: 'profile', profile: { ...n.profile(), daily: 1 } });
      n.run(
        "INSERT INTO events(project,origin,body,status,due,sent,day) VALUES(?,'rhythm-start','朝','read',?,?,'20260506')",
        p,
        n.now(),
        n.now(),
      );
    }
    const s = step(1).sparks[0];
    assert.ok(s.prepared);
    assert.match(s.decision, busy ? /作業/ : /上限/);
    assert.equal(step(45).events.length, 0);
  }
});
test('fatigue blocks spontaneous reports and preparation without suppressing a requested reminder', async (t) => {
  const { n, step, report } = setup(t);
  await n.chat(p, '今日は疲れた');
  step(29);
  report('blocked');
  n.command(p, { op: 'remind', minutes: 1, body: '水' });
  const v = step(2);
  assert.equal(v.sparks.length, 0);
  assert.deepEqual(
    v.events.filter((e) => e.sent).map((e) => e.origin),
    ['reminder'],
  );
  await n.chat(p, 'もう大丈夫');
  assert.ok(step(1).events.some((e) => e.sent && e.origin.startsWith('report-')));
});
test('earlier feedback affects this project only, never bypasses focus', (t) => {
  for (const project of [p, '別案件']) {
    const { n, step } = setup(t);
    for (let i = 1; i <= 2; i++) {
      const at = n.now() - i * 3600000;
      const id = Number(
        n.run(
          "INSERT INTO events(project,origin,body,status,due,sent) VALUES(?,'spark','過去','read',?,?)",
          project,
          at,
          at,
        ).lastInsertRowid,
      );
      n.command(project, { op: 'timing', id, rating: 'soon' });
    }
    n.command(p, { op: 'focus', minutes: 45 });
    assert.equal(step(31).sparks.length, 0);
    assert.equal(step(16).sparks[0].prepared, project !== p);
  }
});
test('a recent commit and an unanswered question both defer a well supported idea', async (t) => {
  for (const git of [true, false]) {
    const { n, step, report } = setup(t);
    await n.chat(p, done);
    if (git) {
      step(29);
      n.gitContext = {
        checked: n.now(),
        project: p,
        items: [{ kind: 'git', at: n.now(), body: 'カメラの修正', label: 'Git', version: 1, id: 'one' }],
      };
    } else {
      report('ask');
      step(1);
    }
    const v = step(git ? 2 : 30);
    assert.equal(v.sparks[0].prepared, true);
    assert.match(v.sparks[0].decision, git ? /コミット/ : /相談/);
  }
});
