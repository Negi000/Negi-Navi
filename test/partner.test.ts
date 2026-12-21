import test from 'node:test';
import assert from 'node:assert/strict';
import { Navi } from '../src/core.ts';
import { pairActivity, receiveActivity } from '../src/activity.ts';
const day = 86400000,
  p = '足あと',
  walk = '散歩に合わせて色が変わったら面白い';
function setup(t: test.TestContext) {
  let time = Date.parse('2026-02-05T10:00:00+09:00');
  const n = new Navi(':memory:', () => time);
  t.after(() => n.close());
  const key = pairActivity(n, p);
  const wait = (days: number) => (time += day * days);
  const cmd = (op: string, data = {}) => n.command(p, { op, ...data });
  const pitch = (...prompts: string[]) => {
    receiveActivity(n, key, { prompts });
    time += 31 * 60000;
    n.tick();
    return n.view(p).sparks.find((x) => x.state === 'open')!;
  };
  const prep = () => {
    n.capture(p, 'メモ', '本人', '育成ゲームが好き');
    wait(0.01);
    const s = pitch(walk);
    cmd('sparkSave', { id: s.id });
    return s.id;
  };
  const view = () => n.view(p).partner!;
  return { n, wait, cmd, pitch, prep, view };
}
test('bookmark and trial are not wins, a corrected outcome replaces the earlier one, clearing erases it', (t) => {
  const { n, cmd, prep, view } = setup(t);
  const id = prep();
  assert.equal(view().topics.length, 0);
  cmd('evaluate', { id, version: 0, result: 'tried' });
  assert.equal(view().topics[0].delta, 0);
  cmd('evaluate', { id, version: 1, result: 'helpful' });
  assert.equal(view().topics[0].delta, 2);
  assert.throws(() => cmd('evaluate', { id, version: 1, result: 'miss' }));
  assert.throws(() => n.command('別', { op: 'evaluate', id, version: 2, result: 'miss' }));
  cmd('evaluate', { id, version: 2, result: 'none' });
  assert.equal(view().topics.length, 0);
  cmd('evaluate', { id, version: 3, result: 'cost' });
  cmd('clearInbox');
  assert.equal(n.row('SELECT count(*) c FROM outcomes').c, 0);
  assert.equal(view().records.length, 0);
});
test('explicit cost in chat changes the next experiment, no label applied to ambiguous references', async (t) => {
  const { n, cmd, prep, pitch, wait, view } = setup(t);
  prep();
  await n.chat(p, 'この前の案、手間が大きかった');
  assert.equal(view().topics[0].cost, 1);
  const reply = await n.chat(p, '散歩の機能を増やそうと思う。ナギはどう思う？');
  assert.match(reply.answer, /反対.*手間/);
  wait(8);
  const second = pitch('散歩の結果を表示できたら便利');
  assert.match(second.trial, /5分/);
  cmd('sparkSave', { id: second.id });
  assert.match(n.view(p).sparks.find((x) => x.id === second.id)!.trial, /5分/);
  assert.match((await n.chat(p, 'この前の案、役に立った')).answer, /変えていません/);
  assert.equal(view().topics[0].helpful, 0);
});
test('topic priority breaks a tie; two independent wins support an opinion, fading after 180 days', async (t) => {
  const { n, cmd, pitch, prep, wait, view } = setup(t);
  const id = prep();
  cmd('evaluate', { id, result: 'helpful', version: 0 });
  wait(8);
  n.capture(p, 'メモ', '本人', '家電のスイッチ');
  wait(0.01);
  const s = pitch('散歩でスタンプを集められたら便利', '音声で操作できたら便利');
  assert.match(s.body, /散歩/);
  cmd('sparkSave', { id: s.id });
  cmd('evaluate', { id: s.id, result: 'helpful', version: 0 });
  assert.match((await n.chat(p, 'ナギは何が好き？')).answer, /散歩.*2件/);
  assert.doesNotMatch((await n.chat('別', 'ナギは何が好き？')).answer, /散歩/);
  wait(181);
  assert.equal(view().topics.length, 0);
});
test('old promise mentioned on relevant greeting only, never completed by inference', async (t) => {
  const { n, wait, cmd } = setup(t);
  await n.chat(p, '一緒に歩数表示を試すって約束ね');
  wait(90);
  await n.chat(p, '歩数表示を実装した');
  cmd('focus', { minutes: 30 });
  assert.doesNotMatch((await n.chat(p, 'おはよう')).answer, /約束/);
  wait(1);
  assert.match((await n.chat(p, 'おはよう')).answer, /91日前の約束.*歩数表示/);
  assert.doesNotMatch((await n.chat(p, 'ただいま')).answer, /約束/);
  const g = n.view(p).commitments[0];
  assert.equal(g.state, 'active');
  cmd('goalState', { id: g.id, version: g.version, state: 'done' });
  wait(30);
  await n.chat(p, '歩数を試した');
  wait(1);
  assert.doesNotMatch((await n.chat(p, 'おはよう')).answer, /約束/);
  assert.equal(n.view(p).commitments[0].state, 'done');
});
test('retired goal is not sent as active; stale changes refused; updated goal has its own lifecycle', async (t) => {
  const { n, cmd } = setup(t);
  await n.chat(p, '散歩アプリの完成が目標');
  const g = n.view(p).commitments[0];
  cmd('goalState', { id: g.id, version: 1, state: 'retired' });
  let input = '';
  n.provider = async (r) => {
    input = r.input;
    return '回答';
  };
  await n.chat(p, '散歩アプリの相談です', true);
  assert.ok(input && !input.includes('散歩アプリの完成'));
  cmd('memory', { kind: '目標', name: g.name, version: 1, value: 'テストの完了' });
  assert.throws(() => cmd('goalState', { id: g.id, version: 1, state: 'done' }));
  assert.equal(n.view(p).commitments[0].state, 'active');
});
test('attachment uses real milestones and respects pause and project boundaries', async (t) => {
  const { n, wait, cmd, prep } = setup(t);
  const id = prep();
  await n.chat(p, '地図が完成した');
  wait(1);
  await n.chat(p, '音声案内を実装した');
  assert.match((await n.chat(p, 'このプロジェクトをどう思う？')).answer, /地図.*音声案内/);
  assert.doesNotMatch((await n.chat('別', 'このプロジェクトをどう思う？')).answer, /地図/);
  cmd('pauseLearning');
  assert.equal(n.view(p).partner, null);
  assert.throws(() => cmd('evaluate', { id, version: 0, result: 'adopted' }));
});
test('declines risky scope without assuming agreement, does not object to already staged work', async (t) => {
  const { n } = setup(t);
  assert.match((await n.chat(p, '全部まとめて公開するよ。ナギはどう思う？')).answer, /反対.*切り分け/);
  assert.doesNotMatch((await n.chat(p, '一気に公開しないで段階的に試そう。ナギはどう思う？')).answer, /反対/);
});
test('unrelated work does not bring back an older promise or cross project boundaries', async (t) => {
  const { n, wait } = setup(t);
  await n.chat(p, '一緒に歩数表示を試すって約束ね');
  wait(75);
  await n.chat('別', '歩数表示を実装した');
  await n.chat(p, '音声入力を実装した');
  assert.doesNotMatch((await n.chat(p, 'こんにちは')).answer, /約束/);
  assert.doesNotMatch((await n.chat('別', 'おはよう')).answer, /約束/);
});
