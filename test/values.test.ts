import test from 'node:test';
import assert from 'node:assert/strict';
import { Navi } from '../src/core.ts';
import { outlook, wishes, wishDraft } from '../src/wishes.ts';
import { replayValues } from '../src/values-demo.ts';
import { Phone } from '../src/phone.ts';
const p = 'ホーム',
  day = 86400000;
function setup(t: test.TestContext) {
  let now = Date.parse('2026-05-01T10:00+09:00');
  const n = new Navi(':memory:', () => now);
  t.after(() => n.close());
  const wait = (days = 1) => (now += day * days);
  const say = async (text: string) => {
    await n.chat(p, text);
  };
  const arc = async (topic: string, tail = 'が楽しかった') => {
    for (const end of ['が動かない', 'を試した', 'が直った', tail]) {
      if (end) await say(topic + end);
      wait();
    }
  };
  return { n, arc, say, wait };
}
test('180 days: repeated setbacks, new joys, two restarts and one protected shared goal', async () => {
  const { calls, requests, log } = await replayValues();
  assert.deepEqual(
    log.map((x) => x.priority),
    [undefined, 'recover', 'recover', 'recover', 'joy', 'joy'],
  );
  assert.equal(log[2].agreed, log.at(-1)?.agreed);
  assert.match(log[2].agreed!, /守れる/);
  assert.notEqual(log[3].evolving, log[4].evolving);
  assert.match(log[4].answer, /前は.*今は/);
  assert.equal(calls, 0);
  assert.equal(requests, 0);
});
test('same-day joy, repeated words and long silence never substitute for independent days', async (t) => {
  const { n, arc, say, wait } = setup(t);
  for (const name of ['道案内', '音声入力']) await arc(name, '');
  await say('道案内が楽しかった');
  await say('音声入力が楽しかった');
  wait();
  await say('音声入力が楽しかった');
  wait(150);
  await arc('歩数表示');
  assert.equal(outlook(n, p), undefined);
});
test('two returns after a week can change a future trial; project boundaries and learning pause apply', async (t) => {
  const { n, arc, say, wait } = setup(t);
  for (const name of ['道案内', '音声入力']) {
    await arc(name, '');
    wait(8);
    await say(name + 'を検証した');
    wait();
  }
  assert.equal(outlook(n, p)?.kind, 'return');
  assert.match(wishes(n, p)[0].step, /一週間/);
  assert.equal(outlook(n, '別'), undefined);
  n.command(p, { op: 'pauseLearning' });
  assert.equal(outlook(n, p), undefined);
  n.command(p, { op: 'resumeLearning' });
  assert.equal(outlook(n, p)?.kind, 'return');
  n.command(p, { op: 'clear' });
  assert.equal(outlook(n, p), undefined);
});
test('withdrawn evidence rolls back the interpretation and invalidates stale approval, without exporting quotes', async (t) => {
  const { n, arc } = setup(t);
  await arc('道案内');
  await arc('音声入力');
  await arc('歩数表示', '');
  const w = wishes(n, p).find((x) => x.topic === '歩数表示')!;
  assert.equal(w.focus, 'joy');
  const at = n.diary(p).find((e) => e.body === '音声入力が楽しかった')!;
  n.command(p, { op: 'removeEntry', id: at.turn, version: at.version });
  assert.equal(outlook(n, p), undefined);
  assert.throws(() => n.command(p, { op: 'setWish', state: 'together', id: w.id, key: w.key }));
  await arc('日誌表示');
  const next = wishes(n, p).find((x) => x.id === w.id)!;
  n.command(p, { op: 'setWish', state: 'together', id: w.id, key: next.key });
  const draft = wishDraft(n, p, wishes(n, p).find((x) => x.id === w.id)!);
  assert.match(draft, /喜び/);
  assert.doesNotMatch(draft, /楽しかった|日誌表示|道案内/);
});
test('phone and desktop share the same outlook, no automatic model call', async (t) => {
  const { n, arc } = setup(t);
  await arc('道案内');
  await arc('音声入力');
  let calls = 0;
  n.provider = async () => {
    calls++;
    return 'mock';
  };
  const phone = new Phone(n, p, 'https://navi.example');
  const token = phone.redeem(phone.pair().url.split('=')[1]);
  const v = await phone.run(token, { op: 'view' });
  assert.deepEqual(v.values, n.view(p).values);
  const reply = await phone.run(token, { op: 'talk', text: 'ナギの価値観は？', engine: 'auto-api' });
  assert.match(JSON.stringify(reply), /小さな達成/);
  assert.equal(calls, 0);
});
test('ordinary conversation can teach quiet companionship, reset removes its evidence', async (t) => {
  const { n, wait, say } = setup(t);
  for (const name of ['道案内', '音声入力']) {
    await say(name + 'が動かない');
    await say('聞いてくれて助かった');
    wait();
    await say(name + 'を試した');
    wait();
    await say(name + 'が直った');
    wait();
  }
  assert.equal(outlook(n, p)?.kind, 'listen');
  wait(100);
  await say('道案内を検証した');
  wait(3600000 / day);
  n.tick();
  assert.equal(n.relationship(p).style, null);
  assert.ok(!wishes(n, p).some((w) => w.event));
  assert.match(wishes(n, p)[0].step, /呼ばれた/);
  n.command(p, { op: 'resetSupport' });
  assert.equal(outlook(n, p), undefined);
});
