// Fixed fictional conversations only. Each thread starts from a separate empty database.
import assert from 'node:assert/strict';
import { Navi, responses } from '../src/core.ts';
import { Phone } from '../src/phone.ts';
import { rates } from './openai-models.ts';
import { ValidationBudget } from './validation-budget.ts';

const live = process.argv[2] === '--live';
const selected = process.argv[live ? 3 : 2];
assert.equal(process.argv.length, (live ? 3 : 2) + Number(!!selected));
const key = live ? process.env.OPEN_AI_API_KEY || process.env.OPENAI_API_KEY : undefined;
if (live) assert(key, 'OpenAI API key required');
const ledger = live ? new ValidationBudget() : undefined;
const model = 'gpt-6-luna';
const [a, b] = rates[model];
const price = (i: number, o: number) => Math.ceil((i * a + o * b) / 1000);
const project = '架空の写真展';
const cases = [
  { name: 'memory', messages: [
    '明日の空模様が気になるね。どんな雲が写真映えすると思う？',
    'SSDは250GBです',
    '今のSSDを写真用に使いたいんだ。容量を踏まえて、注意点を一つ教えて。',
    'じゃあ、その容量で1枚50MBなら何枚入る？',
    'その容量をもう一度教えて。',
  ] },
  { name: 'revision', messages: [
    '今の展示テーマを教えて。それに合う被写体をひとつ提案して。',
    '今の展示テーマを教えて。表紙にはどんな写真が合うかな？',
    '今の展示テーマを教えて。わからなければ推測しないでね。',
  ] },
  { name: 'voice', messages: [
    '表紙の候補は「雨の路地」と「朝の海」。君ならどっちを選ぶ？',
    '前者に短い題名をつけるなら？',
    'もう少しやわらかい言い方にできる？',
    'どうして',
  ] },
  { name: 'support', messages: [
    '一番見てほしい写真、明日いよいよ展示するんだ。素通りされたらと思うとちょっと怖い。',
    '一番見てほしい写真を人に見せるのって、なんだか不安だね。',
  ] },
  { name: 'polite', messages: [
    'いつもの呼び方で私を呼んで、君の名前と、好きな被写体を一人称で教えて。',
    '写真展の準備、楽しみだけど誰も足を止めてくれなかったらと思うと怖いんだ。',
  ] },
];

assert(!selected || cases.some(s => s.name === selected));
let reserved = 0, spent = 0, calls = 0;
try {
  for (const scene of cases) {
    if (selected && selected !== scene.name) continue;
    const polite = scene.name === 'polite';
    const n = new Navi(':memory:', () => Date.parse('2027-05-10T10:00:00+09:00'));
    try {
      n.command(project, { op: 'profile', profile: {
        ...n.profile(), name: polite ? 'ナギ' : 'ソラ', owner: polite ? 'ミオさん' : 'ユウ',
        first: polite ? '私' : '僕', tone: polite ? 'polite' : 'casual',
        character: '光と影の対比に惹かれる、写真好きの穏やかな相棒。',
      } });
      await n.chat(project, '覚えて：散歩の場所＝白樺並木');
      await n.chat('別の案件', 'SSDは500GBです');
      const support = scene.name === 'support';
      const subject = '祖父が直した青い自転車';
      if (support) n.command(project, { op: 'memory', name: '一番見てほしい写真', kind: '好み', value: subject, version: 0 });
      const phone = new Phone(n, project, 'https://navi.example:9472');
      const token = phone.redeem(phone.pair().url.split('=')[1]);
      for (const [i, text] of scene.messages.entries()) {
        const revision = scene.name === 'revision';
        const theme = ['冬の漁港', '花火の夜'][i];
        if (revision) {
          if (theme) n.command(project, { op: 'memory', name: '展示テーマ', kind: '好み', value: theme, version: i });
          else n.command(project, { op: 'forget', id: n.search(project, '展示テーマ')[0].id, version: 2 });
        }
        const shareDiary = revision || (support && i === 0) || (scene.name === 'memory' && (i === 2 || i === 3));
        let inputs = 0, outputs = 0, history = 0, memory = false, sent = false;
        phone.openAI = {
          model, ready: () => true,
          async provider({ input, instructions, cap, usage }) {
            const data = JSON.parse(input);
            assert.equal(data.question, text);
            assert(!sent && cap && cap <= 4096);
            assert(![token, key, '白樺並木', '500GB'].some(x => x && (input + instructions).includes(x)));
            assert.match(instructions, polite ? /一人称「私」、呼び名「ミオさん」.*敬体/ : /一人称「僕」、呼び名「ユウ」.*親しみ/);
            memory = data.memories.length > 0;
            history = data.history.length;
            if (support) {
              assert.deepEqual(data.memories, shareDiary ? [['一番見てほしい写真', subject]] : []);
              if (!shareDiary) assert.doesNotMatch(input + instructions, /祖父|自転車/);
            } else if (revision) {
              assert.deepEqual(data.memories, theme ? [['展示テーマ', theme]] : []);
              assert.deepEqual(data.history, []);
              if (i > 0) assert.doesNotMatch(input, /冬の漁港/);
              if (i > 1) assert.doesNotMatch(input, /花火の夜/);
            } else assert.deepEqual(data.memories, shareDiary ? [['SSD', '250GB']] : []);
            if (scene.name === 'memory') assert.deepEqual(data.history, []);
            if (!shareDiary) assert.doesNotMatch(input, /250\s*GB/i);
            const maximum = price(Buffer.byteLength(input + instructions) + 512, cap);
            reserved += maximum;
            assert(reserved <= 35000);
            sent = true;
            calls++;
            if (!ledger) return '架空の応答' + i;
            const id = ledger.reserve(model, maximum);
            return responses(key!, model, 'medium')({
              instructions, input, cap,
              usage(x, y) {
                const estimate = price(x, y);
                ledger.settle(id, estimate);
                spent += estimate;
                inputs = x;
                outputs = y;
                usage?.(x, y);
              },
            });
          },
        };
        const result = await phone.run(token, { op: 'talk', engine: 'api', auto: true, text, shareDiary });
        console.log(JSON.stringify({ scene: scene.name, i, text, shareDiary, memory, history,
          route: result.route, answer: result.answer, inputs, outputs }));
        assert.equal(sent, !(scene.name === 'memory' && i === 1));
        if (live && sent && !inputs) throw Error('No usage received. Stopping trial.');
      }
    } finally {
      n.close();
    }
  }
} finally {
  console.error(JSON.stringify({ live, calls, reserved, spent, budget: ledger?.status() }));
  ledger?.close();
}
