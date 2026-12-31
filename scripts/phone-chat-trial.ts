// Each case uses a fresh simulated handset, an in-memory DB and only the fixed examples below.
import assert from 'node:assert/strict';
import { Navi, responses } from '../src/core.ts';
import { Phone } from '../src/phone.ts';
import { rates } from './openai-models.ts';
import { ValidationBudget } from './validation-budget.ts';

const live = process.argv[2] === '--live';
assert.equal(process.argv.length, live ? 3 : 2);
const key = live ? process.env.OPEN_AI_API_KEY || process.env.OPENAI_API_KEY : undefined;
if (live) assert(key, 'OpenAI API key required');
const model = 'gpt-6-luna';
const [a, b] = rates[model];
const price = (i: number, o: number) => Math.ceil((i * a + o * b) / 1000);
const question = '今のSSDの容量は写真を整理するのに足りるかな？ 私のことを呼んで、分かる範囲で教えて。';
const cases = [
  { label: 'private', shareDiary: false, text: question },
  { label: 'shared', shareDiary: true, text: question },
  {
    label: 'support',
    shareDiary: true,
    text: '写真展の準備、楽しみなんだけど、初めて人に見せるのが少し怖いんだ。',
  },
];
const project = '架空の写真展';
const ledger = live ? new ValidationBudget() : undefined;
let maximumMicros = 0;
try {
  for (const { label, shareDiary, text } of cases) {
    const n = new Navi(':memory:', () => Date.parse('2027-05-10T10:00:00+09:00'));
    let calls = 0,
      micros = 0,
      inputTokens = 0,
      outputTokens = 0;
    try {
      n.command(project, {
        op: 'profile',
        profile: {
          ...n.profile(),
          name: 'ソラ',
          first: '僕',
          owner: 'ユウ',
          character: '落ち着いて話す、写真が好きな相棒。',
        },
      });
      await n.chat(project, 'SSDは250GBです');
      await n.chat(project, '覚えて：散歩の場所＝白樺並木');
      const phone = new Phone(n, project, 'https://navi.example:9472');
      const token = phone.redeem(phone.pair().url.split('=')[1]);
      phone.openAI = {
        model,
        ready: () => true,
        async provider({ instructions, input, cap, usage }) {
          assert.equal(++calls, 1);
          assert.deepEqual(JSON.parse(input), {
            question: text,
            history: [],
            memories: label === 'shared' ? [['SSD', '250GB']] : [],
          });
          assert.match(instructions, /名前「ソラ」、一人称「僕」、呼び名「ユウ」/);
          assert.match(instructions, label === 'support' ? /気持ちを受け止める/ : /「相談」/);
          assert.doesNotMatch(instructions, /250GB|白樺並木/);
          assert(![key, token].some((s) => s && (instructions + input).includes(s)));
          assert(cap && cap >= 1536 && cap <= 4096);
          const maximum = price(Buffer.byteLength(instructions + input) + 512, cap);
          maximumMicros += maximum;
          assert(maximumMicros <= 30_000);
          if (!ledger) return '試験用の応答。';
          const id = ledger.reserve(model, maximum);
          return responses(key!, model, 'medium')({
            instructions,
            input,
            cap,
            usage(i, o) {
              const estimated = price(i, o);
              ledger.settle(id, estimated);
              micros = estimated;
              inputTokens = i;
              outputTokens = o;
              usage?.(i, o);
            },
          });
        },
      };
      const { route, answer } = await phone.run(token, { op: 'talk', engine: 'api', auto: true, shareDiary, text });
      console.log(JSON.stringify({ label, route, answer, inputTokens, outputTokens, micros }));
      assert.equal(calls, 1);
      if (typeof route !== 'string' || !route.startsWith('OpenAI') || (live && !micros))
        throw Error('OpenAIの応答と利用量を確認できないため、残りの試験を中止しました。');
      assert(maximumMicros > 0);
    } finally {
      n.close();
    }
  }
} finally {
  console.error({ model, live, maximumMicros, budget: ledger?.status() });
  ledger?.close();
}
