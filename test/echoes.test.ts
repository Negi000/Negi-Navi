import test from 'node:test';
import assert from 'node:assert/strict';
import { Navi } from '../src/core.ts';
import { Phone } from '../src/phone.ts';
import { replayEchoes } from '../src/echoes-demo.ts';
import { explainEcho } from '../src/echoes.ts';
const p = 'ホーム',
  day = 86400000,
  walk = '散歩してきたよ',
  again = '今日は歩数表示の続きをやろうかな';
function setup(t: test.TestContext) {
  let now = Date.parse('2026-05-01T10:00+09:00');
  const inputs: string[] = [];
  const n = new Navi(
    ':memory:',
    () => now,
    async (r) => {
      inputs.push(r.input);
      return '比較の条件を整理してみよう。';
    },
  );
  n.gemini = n.provider;
  t.after(() => n.close());
  const wait = (ms = day) => (now += ms);
  const say = async (text: string) => (await n.chat(p, text)).answer;
  const arc = async (topic = '歩数表示') => {
    for (const tail of ['が動かない', 'を試した', 'が直った']) {
      await say(topic + tail);
      wait();
    }
  };
  const phone = new Phone(n, p, 'https://navi.example');
  const token = phone.redeem(phone.pair().url.split('=')[1]);
  const run = (op: string, a: any = {}) => phone.run(token, { op, ...a });
  return { n, inputs, say, arc, wait, run };
}
test('90 days with two restarts, a walk, a shift in values, listening and silence', async () => {
  const r = await replayEchoes();
  assert.equal(r.calls, 0);
  assert.deepEqual(
    r.log.filter((x) => x.personal).map((x) => x.day),
    [5, 18, 28],
  );
  assert.match(r.log.find((x) => x.day === 18)!.answer, /振り返れたら/);
  assert.match(r.log.find((x) => x.day === 21)!.answer, /聞いてる/);
  assert.equal(r.log.at(-1)?.answer, 'おかえり。');
});
test('phone and desktop share limits; replies and follow-ups stay out of drafts and automatic model context', async (t) => {
  const { n, arc, run, say, inputs } = setup(t);
  await arc();
  const before = n.diary(p);
  const first = await run('talk', { text: walk, auto: true, engine: 'api' });
  assert.match(first.answer!, /散歩した気分/);
  const why = await run('talk', { text: 'どうして？', engine: 'api' });
  assert.match(why.answer!, /歩数表示が直った/);
  assert.equal(await say(walk), 'おかえり。');
  assert.deepEqual(n.diary(p), before);
  assert.equal(inputs.length, 0);
  assert.doesNotMatch((await run('draft')).body!, /散歩|歩数|どうして/);
  await n.chat(p, 'ゲームの設計を比較して', true, false, false, {});
  assert.equal(inputs.length, 1);
  assert.doesNotMatch(inputs[0], /散歩|歩数/);
  assert.equal(n.taskList(p).length, 0);
});
test('privacy, focus, quiet hours, brief mode, listening and paused goals all win', async (t) => {
  const { n, arc, say, wait } = setup(t);
  await arc();
  assert.equal((await n.chat('別', walk)).answer, 'おかえり。');
  n.command(p, { op: 'focus', minutes: 30 });
  assert.equal(await say(walk), 'おかえり。');
  wait(14 * 3600000);
  assert.equal(await say(walk), 'おかえり。');
  wait(10 * 3600000);
  n.command(p, { op: 'pauseLearning' });
  assert.equal(await say(walk), 'おかえり。');
  n.command(p, { op: 'resumeLearning' });
  const profile = n.profile();
  n.command(p, { op: 'profile', profile: { ...profile, style: 'brief' } });
  assert.equal(await say(walk), 'おかえり。');
  n.command(p, { op: 'profile', profile });
  await say('今日はただ聞いてほしい');
  assert.doesNotMatch(await say(walk), /育ったら/);
  wait();
  const w = n.view(p).wishes[0];
  n.command(p, { op: 'setWish', id: w.id, key: w.key, state: 'pause' });
  assert.equal(await say(walk), 'おかえり。');
});
test('two relevant topics or a missing source never become a guessed memory', async (t) => {
  const { n, arc, say } = setup(t);
  await arc();
  await arc('散歩記録');
  assert.equal(await say(walk), 'おかえり。');
  assert.match(await say(again), /歩数表示/);
  const d = n.diary(p).find((e) => e.body === '歩数表示を試した')!;
  n.command(p, { op: 'removeEntry', id: d.turn, version: d.version });
  assert.equal(explainEcho(n, p, 'どうして？'), undefined);
  n.command(p, { op: 'clear' });
  assert.equal(n.rows('SELECT * FROM echoes').length, 0);
});
test('opt out across devices, opt back in, polite voice, follow-up expiry and no repeat without new evidence', async (t) => {
  const { n, arc, say, wait, run, inputs } = setup(t);
  await arc();
  await run('talk', { engine: 'gemini', text: '思い出話は控えて' });
  assert.equal(await say(walk), 'おかえり。');
  await say('また思い出話して');
  n.command(p, { op: 'profile', profile: { ...n.profile(), tone: 'polite', first: '僕' } });
  assert.match(await say(walk), /僕も.*ですね。$/);
  wait(11 * 60000);
  assert.equal(explainEcho(n, p, 'どうして？'), undefined);
  wait(20 * day);
  assert.equal(await say(walk), 'おかえりなさい。');
  assert.equal(inputs.length, 0);
});
test('novel progress is stored once, questions and explicit generation use their normal routes', async (t) => {
  const { n, arc, wait, inputs } = setup(t);
  await arc();
  const text = '歩数表示を検証した';
  const reply = await n.chat(p, text, true, false, false, {});
  assert.match(reply.answer, /何日も/);
  assert.equal(inputs.length, 0);
  assert.equal(n.diary(p).filter((e) => e.body === text).length, 1);
  wait();
  await n.chat(p, '歩数表示の設計を比較して', true, false, false, {});
  await n.chat(p, again, true);
  assert.equal(inputs.length, 2);
  assert.doesNotMatch(inputs.join(''), /何日も|歩数表示が直った/);
});
test('a longer conversation adds one bounded hint only when sharing, with no second generation or replay', async (t) => {
  const { n, arc } = setup(t);
  await arc();
  const requests: { instructions: string; input: string }[] = [];
  n.provider = async (r) => {
    requests.push(r);
    return '数字が増えていくと、散歩のあとも少し楽しいね。';
  };
  const chat = (share: boolean, text = '歩数表示を眺めているとちょっと楽しいんだ') =>
    n.chat(p, text, true, share, false, {});
  await chat(false);
  assert.equal(requests.length, 1);
  assert.doesNotMatch(requests[0].instructions, /相棒自身の希望/);
  await chat(true);
  assert.equal(requests.length, 2);
  assert.match(requests[1].instructions, /相棒自身の希望.*散歩/);
  assert.doesNotMatch(requests[1].instructions, /歩数表示が動かない/);
  assert.ok(requests[1].input.length + requests[1].instructions.length <= 4600);
  await chat(true, '歩数表示の色もいい感じなんだ');
  assert.equal(requests.length, 3);
  assert.doesNotMatch(requests[2].instructions, /相棒自身の希望/);
  assert.equal(n.row('SELECT count(*) c FROM echoes WHERE root IS NOT NULL').c, 1);
});
test('a change of mind while generating discards the model reply', async (t) => {
  const { n, arc } = setup(t);
  await arc();
  n.provider = async (r) => {
    assert.match(r.instructions, /相棒自身の希望/);
    await n.chat(p, '思い出話は控えて');
    return '少しずつ育っていけたらいいな。';
  };
  await assert.rejects(
    n.chat(p, '歩数表示を眺めているとちょっと楽しいんだ', true, true, false, {}),
    /古い応答/,
  );
  assert.equal(n.row("SELECT count(*) c FROM turns WHERE answer LIKE '少しずつ育って%'").c, 0);
});
