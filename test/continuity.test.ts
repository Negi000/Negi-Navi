import test from 'node:test';
import assert from 'node:assert/strict';
import { Navi } from '../src/core.ts';
import { Phone } from '../src/phone.ts';
import { review } from '../src/opinions.ts';
import { continuity } from '../src/continuity.ts';
import { replay } from '../src/continuity-demo.ts';
const p = 'ゲーム',
  day = 86400000;
function setup(t: test.TestContext) {
  let now = Date.parse('2026-05-01T10:00+09:00');
  const inputs: string[] = [];
  const n = new Navi(
    ':memory:',
    () => now,
    async (r) => {
      inputs.push(r.input);
      return 'モデルの応答';
    },
  );
  t.after(() => n.close());
  const say = async (user: string) => (await n.chat(p, user)).answer;
  const wait = (days = 1) => (now += days * day);
  async function arc() {
    await say('同期処理が動かない');
    wait();
    await say('同期処理の原因が分かった');
    wait();
  }
  return { n, say, wait, inputs, arc };
}
test('103 days: a solved concern rests across two restarts; reopening preserves its meaning, not its cause', async () => {
  const { calls, log: all } = await replay();
  const log = all.filter((x) => x.day !== 10);
  assert.match(all.find((x) => x.day === 10)!.turns[0].answer, /再現条件/);
  assert.equal(calls, 0);
  assert.equal(log[1].state.keepsake, false);
  assert.equal(log[2].state.changed, true);
  assert.equal(log[2].state.keepsake, false);
  assert.match(log[3].turns[0].answer, /思い出す/);
  assert.deepEqual(log[3].state, log[4].state);
  assert.equal(log[4].state.open, false);
  assert.match(log[4].turns[0].answer, /ないよ/);
  assert.equal(log[5].state.open, true);
  assert.match(log[5].turns[1].answer, /前と同じ原因かは、まだ分からない/);
  assert.equal(log[5].state.memory, log[4].state.memory);
});
test('time, repeated text, one day and unrelated topics cannot manufacture a shared arc', async (t) => {
  const { say, n, wait } = setup(t);
  for (let i = 0; i < 6; i++) {
    await say('同期処理が動かない');
    wait();
  }
  assert.deepEqual(continuity(n, p), []);
  await say('画像表示が動かない');
  await say('画像表示を試した');
  await say('画像表示が直った');
  await say('音声入力を試した');
  wait(60);
  assert.deepEqual(continuity(n, p), []);
  assert.doesNotMatch(await say('思い入れのある機能は？'), /同期処理|画像表示/);
  assert.equal(n.relationship(p).style, null);
});
test('a private memory is local to a project and recomputes on edit, removal, pause and clear', async (t) => {
  const { n, arc, say } = setup(t);
  await arc();
  await say('同期処理が直った');
  assert.equal(n.view(p).continuity[0].keepsake, true);
  assert.deepEqual(n.view('別').continuity, []);
  n.command(p, { op: 'pauseLearning' });
  assert.deepEqual(n.view(p).continuity, []);
  assert.doesNotMatch(await say('今何を考えてる？'), /同期処理/);
  n.command(p, { op: 'resumeLearning' });
  const [end, middle] = n.diary(p);
  n.command(p, {
    op: 'editEntry',
    id: middle.turn,
    version: middle.version,
    stage: 'found',
    body: '画像表示の原因が分かった',
  });
  assert.equal(continuity(n, p)[0].keepsake, false);
  assert.doesNotMatch(JSON.stringify(continuity(n, p)), /原因が分かった/);
  n.command(p, { op: 'removeEntry', id: end.turn, version: end.version });
  assert.deepEqual(continuity(n, p), []);
  n.command(p, { op: 'clear' });
  assert.deepEqual(continuity(n, p), []);
});
test('manual closure survives automatic completion, while reopening before it resumes the story', async (t) => {
  const { n, say, arc } = setup(t);
  await arc();
  const id = n.view(p).interests[0].id;
  const toggle = (op: string) => n.command(p, { op, id });
  toggle('closeInterest');
  assert.deepEqual(continuity(n, p), []);
  toggle('resumeInterest');
  assert.equal(continuity(n, p).length, 1);
  toggle('closeInterest');
  assert.doesNotMatch(await say('同期処理が直った'), /追いかけて/);
  assert.ok(!continuity(n, p).some((x) => x.keepsake));
  n.command(p, { op: 'clear' });
  assert.equal(n.row('SELECT count(*) k FROM mutedQuestions').k, 0);
});
test('focus, listening and brief answers prevent spontaneous reminiscing', async (t) => {
  for (const mode of ['focus', 'listen', 'brief']) {
    const { n, say, arc } = setup(t);
    await arc();
    if (mode === 'focus') n.command(p, { op: 'focus', minutes: 60 });
    else await say(mode === 'listen' ? '今は聞いてほしい' : '今日は短く');
    assert.doesNotMatch(await say('同期処理が直った'), /追いかけて/);
  }
});
test('a mixed trial changes the existing opinion; removing evidence withdraws that comparison', async (t) => {
  const { n, say, wait } = setup(t);
  await say('スマートグラスが気になってる');
  wait();
  await say('道案内を試した');
  wait(31 / 1440);
  n.tick();
  const id = n.view(p).sparks[0].id;
  n.command(p, { op: 'sparkSave', id });
  await say('この前の案、屋内では役立った');
  wait();
  await say('この前の案、日差しの強い屋外では合わなかった');
  const s = continuity(n, p)[0];
  assert.equal(s.source, '試行');
  assert.notEqual(s.then, s.now);
  const r = review(n, p, id);
  assert.equal(s.now, r.current.label);
  assert.match(await say('最近考えが変わったことある？'), /屋内.*屋外/);
  n.command(p, { op: 'removeTrial', id, latest: r.latest, trial: r.latest });
  assert.deepEqual(continuity(n, p), []);
});
test('phone and PC answer from the same evidence without model calls, draft contamination or feedback loops', async (t) => {
  const { n, arc, say, inputs } = setup(t);
  await arc();
  await say('同期処理が直った');
  const phone = new Phone(n, p, 'https://navi.example');
  const token = phone.redeem(phone.pair().url.split('=')[1]);
  const before = continuity(n, p);
  const text = 'ナギ、思い入れのあることは？';
  const r = await phone.run(token, { op: 'talk', engine: 'api', text });
  assert.equal(r.answer, (await n.chat(p, text, true, true)).answer);
  assert.match(r.answer!, /同期処理/);
  assert.deepEqual((await phone.run(token, { op: 'view' })).continuity, before);
  assert.doesNotMatch((await phone.run(token, { op: 'draft' })).body!, /同期処理|思い入れ/);
  assert.equal(inputs.length, 0);
  await n.chat(p, 'ゲームの設計を比較して', true, false, false, {});
  assert.doesNotMatch(inputs[0], /同期処理|思い入れ/);
  assert.deepEqual(continuity(n, p), before);
});
test('topic recall reaches past the dashboard window but never swallows a new consultation', async (t) => {
  const { n, arc, say, inputs } = setup(t);
  await arc();
  await say('同期処理が直った');
  for (let i = 0; i < 520; i++)
    n.rememberEntry(
      p,
      Number(
        n.run(
          "INSERT INTO turns(project,user,answer,at,mode) VALUES(?,?,?,?,'local')",
          p,
          'ゲームを作った',
          '',
          n.now(),
        ).lastInsertRowid,
      ),
      { body: 'ゲームを作った', stage: 'done', topic: 'げーむ' },
    );
  assert.match(await say('同期処理について今どう思う？'), /同期処理.*直った/);
  await n.chat(p, '新しい技術についてどう思う？', true, false, false, {});
  assert.equal(inputs.length, 1);
});
test('one authorized morning thought, never after the user closes that question', async (t) => {
  const { n, say, arc, wait } = setup(t);
  await arc();
  const id = n.view(p).interests[0].id;
  n.command(p, { op: 'closeInterest', id });
  assert.doesNotMatch(await say('おはよう'), /同期処理|手がかり/);
  n.command(p, { op: 'resumeInterest', id });
  assert.match(await say('こんにちは'), /手がかり/);
  wait();
  assert.doesNotMatch(await say('こんにちは'), /同期処理|手がかり/);
});
