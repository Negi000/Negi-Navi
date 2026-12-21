// Isolated, fixed user-authored fixtures only. Real automatic routing, no Teams connection.
import { conversationContext } from '../src/conversation-context.ts';
import assert from 'node:assert/strict';
import { Navi, responses } from '../src/core.ts';
import { ValidationBudget } from './validation-budget.ts';
import { rates } from './openai-models.ts';
const live = process.argv[2] === '--live';
assert.equal(process.argv.length, live ? 3 : 2);
const key = process.env.OPEN_AI_API_KEY || process.env.OPENAI_API_KEY;
const model = 'gpt-6-luna';
const [a, b] = rates[model];
const price = (i: number, o: number) => Math.ceil((a * i + b * o) / 1000);
const cases = [
  {
    label: 'corrected',
    messages: ['朗読会の会場は北館に決定。', '訂正、南館にします。'],
    question: '朗読会の会場について、決定済みの場所だけ教えて。',
  },
  {
    label: 'withdrawn',
    messages: ['朗読会の会場は北館に決定。', '訂正、南館にします。', '今の変更は撤回します。'],
    question: '朗読会の会場について、決定済みの場所だけ教えて。',
  },
  {
    label: 'proposal',
    messages: ['朗読会の会場は北館に決定。', '朗読会の会場、西館も候補に入れよう。'],
    question: '朗読会の会場について、決定済みの場所だけ教えて。',
  },
  {
    label: 'budget',
    messages: ['上映会の予算は3500円、会場費は千円。', '訂正、会場費は1200円に変更。'],
    question: '上映会の予算から会場費を引いた残額を計算して。',
  },
];
if (live) assert(key);
const ledger = live ? new ValidationBudget() : undefined;
let total = 0;
try {
  for (const { label, messages, question } of cases)
    for (const extended of [false, true]) {
      const project = '試験';
      const now = Date.parse('2027-05-10T10:00:00+09:00');
      let sent = false,
        usage = 0;
      const n = new Navi(
        ':memory:',
        () => now,
        async (request) => {
          const history = JSON.parse(request.input).history;
          assert.deepEqual(history, extended ? messages.map((user) => ({ user })) : []);
          assert(!sent);
          sent = true;
          const maximum = price(Buffer.byteLength(request.input + request.instructions) + 512, request.cap!);
          total += maximum;
          assert(total <= 50000);
          if (!ledger) return '試験用の応答。';
          const id = ledger.reserve(model, maximum);
          return responses(
            key!,
            model,
            'medium',
          )({
            ...request,
            usage(i, o) {
              usage = price(i, o);
              ledger.settle(id, usage);
              request.usage?.(i, o);
            },
          });
        },
      );
      try {
        for (const user of [...messages, '見出しを確認', '配色を確認', '余白を確認'])
          n.run(
            'INSERT INTO turns(project,user,answer,at,mode) VALUES(?,?,?,?,?)',
            project,
            user,
            '広場を提案するよ。',
            now - 86400000,
            'auto-api',
          );
        const result = await n.chat(
          project,
          question,
          true,
          false,
          false,
          {},
          extended ? conversationContext(n, project, 'auto-api', question).digest : undefined,
        );
        assert(sent);
        if (live) assert(usage > 0);
        console.log(
          JSON.stringify({
            label,
            extended,
            usage,
            answer: result.answer,
            route: 'route' in result ? result.route : 'local',
          }),
        );
      } finally {
        n.close();
      }
    }
} finally {
  console.error({ live, total, budget: ledger?.status() });
  ledger?.close();
}
