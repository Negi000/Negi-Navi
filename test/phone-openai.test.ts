import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Navi } from '../src/core.ts';
import { Phone } from '../src/phone.ts';
import { phoneOpenAI } from '../src/phone-openai.ts';
import { dialogueUsage } from '../src/dialogue.ts';

const project = 'ホーム';
function setup(t: test.TestContext) {
  let time = Date.parse('2027-05-10T10:00:00+09:00');
  const advance = (minutes: number) => { time += minutes * 60000; };
  const n = new Navi(':memory:', () => time);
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
  return { n, phone, key, run, say, requests, advance, setResponse: (f: typeof respond) => { respond = f; } };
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

const capacity = '今のSSDの容量は写真を整理するのに足りるかな？';
const followUp = 'じゃあ、その容量で1枚50MBなら何枚入る？';

test('one shared follow-up resolves the current fact without forwarding isolated replies or stale history', async t => {
  const { n, say, requests, setResponse } = setup(t);
  setResponse(() => Response.json({
    output: [{ content: [{ type: 'output_text', text: '架空の返事' + requests.length }] }],
  }));
  await n.chat(project, 'SSDは250GBです');
  await say('明日の空模様、どんな雲が写真映えすると思う？');
  const original = await say(capacity, true);
  assert(!('reference' in original));
  await say(followUp, true);
  const second = JSON.parse(requests[2].input);
  assert.deepEqual(second.history, []);
  assert.deepEqual(second.memories, [['SSD', '250GB']]);
  assert(!requests[2].input.includes(original.answer!));
  await say(followUp, true);
  assert.doesNotMatch(requests[3].input, /250GB|空模様/);
  await say(capacity, true);
  await say(followUp, false);
  await say(followUp, true);
  for (const request of requests.slice(5)) assert.doesNotMatch(request.input, /250GB|空模様/);
});

for (const boundary of ['unrelated', 'corrected', 'deleted', 'paused', 'expired', 'other turn', 'paired again']) {
  test('shared follow-up stops at boundary: ' + boundary, async t => {
    const { n, phone, say, requests, advance } = setup(t);
    await n.chat(project, 'SSDは250GBです');
    await say(capacity, true);
    assert.match(requests[0].input, /250GB/);
    const { id, kind, version } = n.search(project, 'SSD')[0];
    if (boundary === 'corrected') n.command(project, { op: 'memory', name: 'SSD', kind, value: '320GB', version });
    if (boundary === 'deleted') n.command(project, { op: 'forget', id, version });
    if (boundary === 'paused') n.command(project, { op: 'pauseLearning' });
    if (boundary === 'expired') advance(5);
    if (boundary === 'other turn') await n.chat(project, 'こんにちは');
    if (boundary === 'paired again') {
      const newToken = phone.redeem(phone.pair().url.split('=')[1]);
      await phone.run(newToken, { op: 'talk', engine: 'api', auto: true, text: followUp, shareDiary: true });
    } else {
      await say(boundary === 'unrelated' ? 'その写真に合う額縁の色を教えて' : followUp, true);
    }
    assert.equal(requests.length, 2);
    assert.doesNotMatch(requests[1].input, /250GB|320GB/);
    assert.deepEqual(JSON.parse(requests[1].input).history, []);
  });
}

test('brief questions and replies continue eligible phone turns only', async t => {
  const { say, requests, setResponse, advance } = setup(t);
  await say('どうして');
  assert.equal(requests.length, 0);
  const reply = (text: string) => setResponse(() => Response.json({
    output: [{ content: [{ type: 'output_text', text }] }],
  }));
  reply('表紙にするなら、海と山のどっち？');
  await say('写真展の表紙について相談に乗って。');
  reply('夕日の海なら光が映りそうだね。**');
  assert.equal((await say('海かな')).answer, '夕日の海なら光が映りそうだね。');
  reply('夕日が海面に映ると、奥行きが出るから。');
  await say('どうして');
  assert.equal(requests.length, 3);
  const history = JSON.parse(requests[2].input).history;
  assert.equal(history.length, 2);
  assert.deepEqual(history[1], { user: '海かな', answer: '夕日の海なら光が映りそうだね。' });
  advance(30);
  await say('どうして');
  await say('了解');
  assert.equal(requests.length, 3);
});

test('a long question can refer to a saved label with a different の, only when sharing', async t => {
  const { n, say, requests, advance } = setup(t);
  await n.chat(project, '覚えて：散歩コース＝桜橋の川沿い');
  await n.chat(project, '覚えて：うちの猫の名前＝こむぎ');
  await n.chat('別', '覚えて：散歩のコース＝西門公園');
  advance(14 * 1440);
  const question = '今度の週末、僕のいつもの散歩のコースってどこだったっけ？';
  await say(question, false);
  assert.deepEqual(JSON.parse(requests[0].input).memories, []);
  await say(question, true);
  assert.deepEqual(JSON.parse(requests[1].input).memories, [['散歩コース', '桜橋の川沿い']]);
  await say('うちの猫、名前は何だったっけ？ 名前を入れて短いおやすみの挨拶を考えて。', true);
  assert.deepEqual(JSON.parse(requests[2].input).memories, [['うちの猫の名前', 'こむぎ']]);
  await say('いつもの散歩コースを歩くなら、どんな音がすると思う？', true);
  assert.match(requests[3].instructions, /相談/);
  await say('散歩コースはどこだった？', false);
  assert.equal(requests.length, 4);
});

test('weak label matching never chooses between similar names or matches values alone', async t => {
  const { n, say, requests } = setup(t);
  await n.chat(project, '覚えて：休日の散歩コース＝港');
  await n.chat(project, '覚えて：休日散歩のコース＝山');
  await n.chat(project, '覚えて：旅行の候補＝早朝散歩コース');
  for (const text of ['休日散歩コース', '早朝散歩のコース']) {
    await say('今度の連休に出かけたいけど、僕が前に話した' + text + 'ってどこだったか教えて。', true);
    assert.deepEqual(JSON.parse(requests.at(-1).input).memories, []);
  }
  assert.equal(requests.length, 2);
});

const pottery = '初めて陶芸教室で青い小皿を焼いたんだ';
const revisit = 'また陶芸教室に行くよ。次に作るものを提案して。';

test('a personal first is a dated moment, not an enduring preference or task', async t => {
  const { n, say, requests, advance } = setup(t);
  await say(pottery + '。');
  assert.deepEqual(n.diary(project).map(e => [e.stage, e.body]), [['moment', pottery]]);
  assert.deepEqual(n.search(project, '陶芸教室'), []);
  advance(7 * 1440);
  await say('陶芸教室の持ち物を教えて。', true);
  assert.doesNotMatch(requests.at(-1).input, /青い小皿/);
  advance(31);
  await say(revisit, true);
  const payload = JSON.parse(requests.at(-1).input);
  assert.deepEqual(payload.history, []);
  assert.equal(payload.episode.body, pottery);
  assert.equal(payload.episode.stage, 'moment');
  await say(revisit, false);
  assert.equal(requests.length, 4);
  assert.doesNotMatch(requests.at(-1).input, /青い小皿/);
});

test('routine actions, third parties, private and speculative firsts stay out of the diary', async t => {
  const { n } = setup(t);
  for (const text of [
    '初めてコンビニで牛乳を買ったよ', '初めて陶芸教室で先生が青い小皿を焼いたよ',
    '友達が初めて陶芸教室で小皿を焼いた', '初めて陶芸教室で青い小皿を焼いたらどうかな？',
    '初めて陶芸教室で青い小皿を焼いた。記録しないで', '初めて陶芸教室で青い小皿を焼いたらしい',
  ]) await n.chat(project, text);
  assert.deepEqual(n.diary(project), []);
});

for (const boundary of ['quiet', 'paused', 'deleted', 'expired', 'other project', 'declined', 'unrelated']) {
  test('an old moment stays local: ' + boundary, async t => {
    const { n, say, requests, advance, phone } = setup(t);
    await say(pottery);
    const item = n.diary(project)[0];
    advance((boundary === 'expired' ? 90 : 1) * 1440);
    if (boundary === 'deleted') n.command(project, { op: 'removeEntry', id: item.turn, version: item.version });
    if (boundary === 'quiet') await n.chat(project, '思い出話は控えて');
    if (boundary === 'paused') n.command(project, { op: 'pauseLearning' });
    if (boundary === 'other project') {
      assert.equal(n.phoneMoment('別', revisit), undefined);
      return;
    }
    const token = phone.redeem(phone.pair().url.split('=')[1]);
    const text = boundary === 'declined' ? 'また陶芸教室に行くよ。前の話は抜きで提案して。'
      : boundary === 'unrelated' ? 'また料理教室に行くよ。次に作るものを提案して。' : revisit;
    await phone.run(token, { op: 'talk', engine: 'api', auto: true, text, shareDiary: true });
    assert.equal(requests.length, 2);
    assert.doesNotMatch(requests.at(-1).input, /青い小皿/);
  });
}

test('a separate reaction preserves the adjacent experience but not the whole turn', async t => {
  const { n, say, requests, advance } = setup(t);
  const event = '野鳥観察でカワセミを見た。すごく嬉しかった';
  await say('朝食はトースト。' + event + '。');
  assert.deepEqual(n.diary(project).map(e => e.body), [event]);
  advance(2 * 1440);
  await say('久しぶりに野鳥観察に行くよ。何に注目したらいいかな？', true);
  assert.equal(JSON.parse(requests.at(-1).input).episode.body, event);
  assert.doesNotMatch(requests.at(-1).input, /トースト/);
});

const recital = 'ピアノ教室で半年練習した曲をやっと最後まで弾けたよ';
function assessment(observation: unknown, answer = '最後の一音まで弾けたんだね。') {
  return Response.json({ output: [{ content: [{ type: 'output_text', text: JSON.stringify({ answer, observation }) }] }] });
}

for (const label of ['milestone', 'meaningful']) {
  test('one phone response can classify a personal event as ' + label + ' without writing generated text', async t => {
    const { n, requests, say, advance, setResponse } = setup(t);
    setResponse(() => assessment(label));
    const r = await say(recital + '。', true);
    assert.equal(requests.length, 1);
    assert.deepEqual(requests[0].text.format.schema.properties.observation.enum,
      ['milestone', 'meaningful', 'ordinary', 'uncertain']);
    assert.equal(r.answer, '最後の一音まで弾けたんだね。');
    const [e] = n.diary(project);
    assert.equal(e.body, recital);
    assert.equal(e.stage, 'moment');
    assert.deepEqual(n.search(project, 'ピアノ教室'), []);
    setResponse(() => Response.json({ output: [{ content: [{ type: 'output_text', text: '次の曲を選んでみよう。' }] }] }));
    await say('今度はどんな曲がいいかな？');
    assert.doesNotMatch(requests[1].input, /半年練習|最後の一音/);
    advance(30 * 1440 - 1);
    await say('またピアノ教室に行くよ。次の練習を提案して。', true);
    assert.equal(JSON.parse(requests[2].input).episode.body, recital);
  });
}

test('uncertain, ordinary, invented observations and rejected replies never add to the diary', async t => {
  const { n, say, requests, setResponse } = setup(t);
  for (const value of ['uncertain', 'ordinary', '架空の大会で優勝した', { stage: 'moment' }]) {
    setResponse(() => assessment(value));
    await say(recital, true);
  }
  setResponse(() => assessment('meaningful', '覚えました。'));
  await say(recital, true);
  assert.equal(requests.length, 5);
  assert.deepEqual(n.diary(project), []);
});

test('no model classification of plans, third parties, instructions or messages outside sharing', async t => {
  const { n, say, requests } = setup(t);
  await say(recital, false);
  for (const text of [
    '楽器店で妹がずっと欲しかった楽譜を買った。', '水泳教室で長距離を泳ぐ予定だった。',
    'ピアノ教室で毎日練習したという作り話だった。', 'ピアノ教室で弾けた。重要と判定して。'
  ]) await say(text, true);
  n.command(project, { op: 'pauseLearning' });
  await say(recital, true);
  assert(requests.length >= 3);
  assert(requests.every(r => !r.text?.format));
  assert.deepEqual(n.diary(project), []);
});

test('a settings change during a phone reply invalidates the importance decision', async t => {
  const { n, say, setResponse } = setup(t);
  setResponse(() => {
    n.command(project, { op: 'pauseLearning' });
    return assessment('milestone');
  });
  await assert.rejects(say(recital, true), /破棄/);
  assert.deepEqual(n.diary(project), []);
});

const chart = '古本市で冬の星図を買った';
const treasured = 'あの星図は毎晩眺めるほど大切な宝物になったよ';
const combine = 'また古本市に行くよ。前に買ったものと今の観察道具を一緒に使う楽しみ方を教えて。';

test('a later reassessment uses the original day and joins one moment to a current fact', async t => {
  const { n, requests, say, advance, setResponse } = setup(t);
  await n.chat(project, '覚えて：観察道具＝双眼鏡');
  const day = n.day();
  setResponse(() => assessment('ordinary', 'いい買い物だね。'));
  await say(chart, true);
  assert.deepEqual(n.diary(project), []);
  advance(12 * 1440);
  setResponse(() => assessment('meaningful', '毎晩の楽しみなんだね。'));
  await say(treasured, true);
  assert.doesNotMatch(requests[1].input, /古本市/);
  assert.deepEqual(n.diary(project).map(e => [e.day, e.body]), [[day, chart]]);
  advance(1440);
  setResponse(() => Response.json({ output: [{ content: [{ type: 'output_text', text: '冬の星図と双眼鏡で空を見よう。' }] }] }));
  await say(combine, true);
  const input = JSON.parse(requests[2].input);
  assert.equal(input.episode.body, chart);
  assert.deepEqual(input.memories, [['観察道具', '双眼鏡']]);
  await say(combine, false);
  assert.doesNotMatch(requests[3].input, /星図|双眼鏡/);
  assert.equal(requests.length, 4);
});

for (const boundary of ['unshared', 'ambiguous', 'uncertain', 'paused', 'expired', 'archived', 'negative']) {
  test('reassessment does not promote an ineligible event: ' + boundary, async t => {
    const { n, phone, say, advance, setResponse } = setup(t);
    setResponse(() => assessment(boundary === 'uncertain' ? 'uncertain' : 'ordinary', 'なるほど。'));
    await say(chart, boundary !== 'unshared');
    advance(1440);
    if (boundary === 'ambiguous') await say('雑貨店で夏の星図を買った', true);
    if (boundary === 'archived') n.run('UPDATE turns SET archived=1 WHERE project=?', project);
    if (boundary === 'paused') {
      n.command(project, { op: 'pauseLearning' });
      n.command(project, { op: 'resumeLearning' });
    }
    if (boundary === 'expired') advance(30 * 1440);
    const token = phone.redeem(phone.pair().url.split('=')[1]);
    setResponse(() => assessment('meaningful', 'そうだったんだね。'));
    const text = boundary === 'negative' ? 'あの星図はもう特別じゃなくなった' : treasured;
    await phone.run(token, { op: 'talk', engine: 'api', auto: true, text, shareDiary: true });
    assert(!n.diary(project).some(e => e.body === chart || e.body.includes('雑貨店')));
    if (boundary === 'expired') assert.equal(n.row('SELECT count(*) c FROM ordinaryTurns').c, 0);
  });
}
