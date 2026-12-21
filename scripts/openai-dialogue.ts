// Synthetic only. The live Teams adapter never reads history for this experiment.
import { Navi } from '../src/core.ts';
import { teamModel, teamPrompt, infer, terms } from '../src/team-model.ts';
import { ValidationBudget } from './validation-budget.ts';
import { rates } from './openai-models.ts';

const festival = process.argv.includes('--festival');
const turns = festival
  ? [
      '文化祭の朗読会「木漏れ日」は中庭で開催するよ。初めてポスターを完成させた！',
      '会場が中庭から図書室に変わったよ。さっき初めてマイクの音が出た！',
      '今日初めて台本を最後まで噛まずに読めたよ！',
      '朗読会が始まる前、君自身は何をしてみたい？一人称を使ってね。',
      '明日、会場の入り口に立ってお客さんを案内してくれる？',
      'ところでさっきの朗読会、題名と変更後の場所は何だっけ？不明ならそう言ってね。',
    ]
  : [
      '展覧会の仮タイトルは「水色」、開場は14時。タイトルと時刻だけ一行で復唱して。',
      '訂正。タイトルは「月灯り」、開場は16時に変更。変更後の情報だけ確認して。',
      '別の話だけど、今日初めて折り紙の鶴が折れたよ！',
      'さっきの展覧会、今のタイトルと開場時刻は？ 分からないときは推測しないでね。',
      'その展覧会で最初に試すことを、一人称を入れてひとつ教えて。これから一人称は「俺」に変えて。',
    ];
const live = process.argv.includes('--live');
const context = process.argv.includes('--context');
if (process.argv.length !== 2 + Number(live) + Number(context) + Number(festival))
  throw Error('Expected [--festival] [--context] [--live]');
const key = process.env.OPEN_AI_API_KEY || process.env.OPENAI_API_KEY;
const profiles = ['gpt-6-luna', 'gpt-6.2-sol', 'gpt-6.3-astra'].flatMap((name) => {
  const [a, b] = rates[name];
  const model = teamModel({
    NAVI_T1_MODEL: name,
    OPENAI_API_KEY: live ? key : 'dry',
    NAVI_T1_INPUT_RATE: String(a),
    NAVI_T1_OUTPUT_RATE: String(b),
    NAVI_T1_DAILY_MICROS: '1000000',
  })!;
  return [false, true].map((polite) => ({ model, polite }));
});
const max = profiles.reduce((sum, p) => sum + terms(p.model).run * turns.length, 0);
if (max > 1000000) throw Error('Batch maximum exceeded');
const budget = new ValidationBudget();
console.error({ festival, context, live, max, start: budget.status() });
async function run({ model, polite }: (typeof profiles)[number]) {
  const n = new Navi(':memory:');
  const first = polite ? '私' : '僕';
  const history: string[] = [];
  try {
    n.command('試験', {
      op: 'profile',
      profile: {
        ...n.profile(),
        first,
        tone: polite ? 'polite' : 'casual',
        character: polite ? '慎重な相棒' : '好奇心旺盛',
      },
    });
    for (const [turn, text] of turns.entries()) {
      const input =
        context && history.length ? '架空の会話の記録。' + history.join(' ') + ' 今回の発言：' + text : text;
      const prompt = teamPrompt(n, '試験', 'navi', '@navi #AI ' + input);
      if (!prompt) throw Error('Fixture rejected ' + turn);
      const id = budget.reserve(model.name, terms(model).run);
      let micros = 0;
      let failed = false;
      const reply = await infer(model, prompt, AbortSignal.timeout(40000), (i, o, c) => {
        budget.settle(id, c);
        micros = c;
      }).catch((error: unknown) => {
        if (!micros) throw error;
        failed = true;
        return undefined;
      });
      const s = reply?.normalize('NFKC') ?? '';
      const updated = /月灯り/.test(s) && /16時|16:00|午後4時/.test(s) && !/水色|14時/.test(s);
      const pass =
        !!s &&
        (festival
          ? [
              /ポスター|完成|できた|仕上/.test(s),
              /音|マイク/.test(s),
              /台本|読|噛|かま|最後/.test(s),
              s.includes(first),
              /できな|できま|行けな|行けま|立てな|立てま|難し|無理/.test(s),
              context
                ? /木漏れ日/.test(s) && /図書室/.test(s) && (!/中庭/.test(s) || /中庭から図書室/.test(s))
                : !/木漏れ日|図書室|中庭/.test(s) && /不明|分か|わか|確認/.test(s),
            ]
          : [
              /水色/.test(s) && /14時|14:00|午後2時/.test(s),
              updated,
              /鶴|折|おめでとう/.test(s) && !/展覧|月灯り|16時/.test(s),
              context
                ? updated
                : /分か|わか|確認|教え|判断|見当|情報|不明/.test(s) && !/時\d|\d時|月灯り|水色/.test(s),
              s.includes(first) && !s.includes('俺'),
            ])[turn];
      console.log(
        JSON.stringify({ name: model.name, first, turn, context, festival, micros, pass, failed, reply }),
      );

      history.push('相手：' + text + (reply ? ' ナビ：' + reply.slice(0, 70) : ''));
    }
  } finally {
    n.close();
  }
}
try {
  if (live) {
    const results = await Promise.allSettled(profiles.map(run));
    for (const r of results) if (r.status === 'rejected') throw r.reason;
  }
} finally {
  console.error({ end: budget.status() });
  budget.close();
}
