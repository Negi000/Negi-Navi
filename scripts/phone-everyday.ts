// Fictional phone and local SQLite only. Advance the clock, reopen the DB and renew expired pairing.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Navi, responses } from '../src/core.ts';
import { Phone } from '../src/phone.ts';
import { rates } from './openai-models.ts';
import { ValidationBudget } from './validation-budget.ts';

const live = process.argv[2] === '--live';
assert.equal(process.argv.length, live ? 3 : 2);
const key = live ? process.env.OPEN_AI_API_KEY || process.env.OPENAI_API_KEY : undefined;
if (live) assert(key);
const model = 'gpt-6-luna';
const [a, b] = rates[model];
const price = (i: number, o: number) => Math.ceil((i * a + o * b) / 1000);
const ledger = live ? new ValidationBudget() : undefined;
const dir = mkdtempSync(join(tmpdir(), 'navi-days-'));
const file = join(dir, 'trial.sqlite');
const project = '架空の日常';
const preference = 'そういえば、朝の飲み物はほうじ茶が好きなんだ。';
let day = 0, calls = 0, reserved = 0, spent = 0;
const clock = () => Date.parse('2027-05-10T10:00:00+09:00') + day * 86400000;
let n = new Navi(file, clock);
let phone: Phone, token: string;
function connect() {
  phone = new Phone(n, project, 'https://navi.example:9472');
  token = phone.redeem(phone.pair().url.split('=')[1]);
}
async function say(at: number, text: string, expected = '', shareDiary = true) {
  const newDay = day !== at;
  day = at;
  if (at === 30 || at === 60 || at === 90) {
    n.close();
    n = new Navi(file, clock);
    connect();
  }
  let sent = false, received = false, memory = '', history = 0;
  phone.openAI = { model, ready: () => true, async provider({ instructions, input, cap, usage }) {
    const data = JSON.parse(input);
    assert(!sent && cap && cap <= 4096);
    assert.equal(data.question, text);
    assert.match(instructions, /名前「ソラ」、一人称「僕」、呼び名「ハル」.*親しみ/);
    assert(![token, key, '西門公園', '紫陽花通り'].some(x => x && (input + instructions).includes(x)));
    history = data.history.length;
    if (newDay) assert.equal(history, 0);
    memory = data.memories.map((m: string[]) => m[1]).join(',');
    assert.equal(memory, expected);
    for (const value of ['桜橋の川沿い', '風車の丘', 'ほうじ茶', 'こむぎ'])
      if (value !== expected) assert(!input.includes(value));
    const max = price(Buffer.byteLength(instructions + input) + 512, cap);
    reserved += max;
    assert(reserved <= 40000);
    sent = true;
    calls++;
    if (!ledger) return '架空の応答' + calls;
    const id = ledger.reserve(model, max);
    return responses(key!, model, 'medium')({ instructions, input, cap, usage(i, o) {
      const cost = price(i, o);
      ledger.settle(id, cost);
      spent += cost;
      received = true;
      usage?.(i, o);
    } });
  } };
  const r = await phone.run(token, { op: 'talk', engine: 'api', auto: true, text, shareDiary });
  console.log(JSON.stringify({ day, text, memory, history, route: r.route, answer: r.answer }));
  assert.equal(sent, !text.startsWith('覚えて：') && text !== preference && day !== 70);
  if (text === preference) assert.equal(n.search(project, '朝の飲み物')[0]?.value, 'ほうじ茶');
  if (live && sent) assert(received);
}
try {
  n.command(project, { op: 'profile', profile: { ...n.profile(), name: 'ソラ', owner: 'ハル',
    first: '僕', tone: 'casual', character: '散歩と街の音が好き。落ち着いた、少しお茶目な相棒。' } });
  await n.chat('別の案件', '覚えて：散歩コース＝西門公園');
  await n.chat(project, '覚えて：通勤経路＝紫陽花通り');
  connect();
  await say(0, '覚えて：散歩コース＝桜橋の川沿い');
  await say(0, preference);
  await say(0, '覚えて：うちの猫の名前＝こむぎ');
  await say(0, '僕のことをいつもの呼び方で呼んで、君の名前と好きなものを教えて。');
  await say(2, '今日は雨で外に出られなかったよ。窓を開けるといい音がしたんだ。');
  await say(2, 'どんな音だと思う？');
  await say(7, '朝の飲み物に合う軽いおやつを一つ教えて。', 'ほうじ茶');
  await say(14, '今度の週末、僕のいつもの散歩のコースってどこだったっけ？', '桜橋の川沿い');
  await say(30, 'うちの猫、名前は何だったっけ？ 名前を入れて短いおやすみの挨拶を考えて。', 'こむぎ');
  await say(34, '仕事でちょっと失敗して落ち込んでる。帰りに焼き芋を買ったら、少しだけほっとしたよ。');
  await say(38, '明日は散歩コースで何の音に耳を澄ませようか？', '桜橋の川沿い');
  await say(45, '覚えて：散歩コース＝風車の丘');
  await say(60, '今の散歩コースに合う短い題名をつけて。', '風車の丘');
  await say(64, '久しぶりに友だちと会えることになったよ。もう何年ぶりだろう。');
  await say(64, '最初の一言、君ならどうする？');
  await say(70, '最近の散歩コースはどこだった？', '', false);
  const m = n.search(project, '散歩コース')[0];
  n.command(project, { op: 'forget', id: m.id, version: m.version });
  await say(75, '僕の散歩コースはどこだった？ わからなければ教えてね。');
  await say(90, '朝の飲み物を覚えてる？ 僕のことをいつもの呼び方で呼んで、君なら何を合わせるか教えて。', 'ほうじ茶');
} finally {
  n.close();
  rmSync(dir, { recursive: true, force: true });
  console.error(JSON.stringify({ live, calls, reserved, spent }));
  ledger?.close();
}
