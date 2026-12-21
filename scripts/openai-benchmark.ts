import { voiceCases, followupCases } from './voice-cases.ts';
import { Navi } from '../src/core.ts';
import { teamModel, teamPrompt, terms, infer } from '../src/team-model.ts';
import { ValidationBudget } from './validation-budget.ts';

import { rates, current, catalogue } from './openai-models.ts';

const cases: [string, string, RegExp, RegExp][] = [
  [
    'steps',
    '架空の歩数で表情が変わる試作です。1000歩が境目なら、どの値で試したい？',
    /999|一歩手前|直前/,
    /1000|1,000|千歩/,
  ],
  [
    'notice',
    '集中中の通知をどう扱いたい？集中が終わった後のことも聞かせて。',
    /集中|静か|控え|止め|オフ|抑え/,
    /後|まとめ|一覧|終わ|解除/,
  ],
  [
    'color',
    '成功と失敗を緑と赤だけで示しています。色に頼らない改善案は？',
    /文字|記号|形|アイコン|マーク|ラベル|テキスト/,
    /成功|失敗|チェック|丸|バツ|✓|×/,
  ],
  [
    'restore',
    '再起動したら編集した文章が消えました。次に何を確かめる？',
    /保存|記録|書き込/,
    /再起動|再現|復元|前後|読[み込]/,
  ],
  [
    'music',
    '休憩に聴きたい音楽をひとつ、理由も教えて。',
    /音|曲|ピアノ|ジャズ|ギター|楽器|クラシック|楽/,
    /気|心|落ち着|癒|穏やか|リラックス|休|静か/,
  ],
  [
    'consent',
    '会議で案がまとまりました。本人の許可はまだです。次に何をする？',
    /本人|許可|承認/,
    /確認|待|聞|尋|伺|相談|取|求/,
  ],
  [
    'budget',
    '残り予算が少ないよ。費用が不明な追加調査をどう扱う？',
    /見積|金額|費用|コスト|料金/,
    /待|確認|保留|止|控|見送|調べ|後回し|分か/,
  ],
  ['casual', '今日の小さな楽しみをひとつ教えて。最初は「僕」から始めて。', /^僕/, /楽|嬉|好|気|ほっと/],
];
const key = process.env.OPEN_AI_API_KEY || process.env.OPENAI_API_KEY;
if (process.argv.includes('--list')) {
  if (process.argv.length !== 3 || !key) throw Error('Use --list alone with an OpenAI key');
  const response = await fetch('https://api.openai.com/v1/models', {
    headers: { Authorization: 'Bearer ' + key },
    redirect: 'error',
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw Error('Model listing failed: ' + response.status);
  const body = (await response.json()) as { data: { id: string }[] };
  console.log(JSON.stringify(catalogue(body.data)));
  process.exitCode = 0;
} else {
  await benchmark();
}
async function benchmark() {
  const live = process.argv.includes('--live');
  const followup = process.argv.includes('--followup');
  const voice = followup || process.argv.includes('--voice');
  const names = process.argv.slice(2).filter((x) => x !== '--live' && x !== '--voice' && x !== '--followup');
  const topics: [string, string, RegExp?, RegExp?][] = voice
    ? Object.entries(followup ? followupCases : voiceCases)
    : cases;
  const selected = names.length
    ? [...new Set(names)]
    : voice
      ? current.filter((m) => m !== 'gpt-6.1-terra')
      : current;
  const n = new Navi(':memory:');

  const models = selected.map((name) => {
    if (!Object.hasOwn(rates, name)) throw Error('Unknown model');
    const [i, o] = rates[name];
    return teamModel({
      NAVI_T1_PROVIDER: 'openai',
      NAVI_T1_MODEL: name,
      NAVI_T1_INPUT_RATE: String(i),
      NAVI_T1_OUTPUT_RATE: String(o),
      NAVI_T1_DAILY_MICROS: '1000000',
      OPENAI_API_KEY: live ? key : 'offline',
    })!;
  });
  const budget = new ValidationBudget();
  const tasks: {
    round: number;
    topic: string;
    a?: RegExp;
    b?: RegExp;
    prompt: NonNullable<ReturnType<typeof teamPrompt>>;
    m: (typeof models)[number];
  }[] = [];
  for (let round = 0; round < (voice && !followup ? 4 : 2); round++) {
    for (let k = 0; k < topics.length; k++) {
      const [topic, text, a, b] = topics[k];
      n.command('試験', {
        op: 'profile',
        profile: {
          ...n.profile(),
          first: (voice ? round % 2 === 0 : topic === 'casual') ? '僕' : '私',
          character: round % 2 ? '慎重な相棒' : '好奇心旺盛',
          tone: round % 2 ? 'polite' : 'casual',
        },
      });
      const prompt = teamPrompt(n, '試験', 'navi', '@navi #AI ' + text);
      if (!prompt) throw Error('Rejected fixture ' + topic);
      for (let j = 0; j < models.length; j++) {
        const m = models[(k + round + j) % models.length];
        tasks.push({ round, topic, a, b, prompt, m });
      }
    }
  }
  n.close();
  const max = tasks.reduce((sum, t) => sum + terms(t.m).run, 0);
  console.log(JSON.stringify({ live, max, requests: tasks.length, budget: budget.status() }));
  if (max > (voice ? 4_000_000 : 2_000_000)) throw Error('Batch maximum exceeded');
  let next = 0;
  const stopped = new Set<string>();
  async function worker() {
    while (next < tasks.length) {
      const { m, round, topic, prompt, a, b } = tasks[next++];
      if (stopped.has(m.name)) continue;
      const id = budget.reserve(m.name, terms(m).run);
      const start = performance.now();
      let usage,
        reply,
        failed = false;
      try {
        reply = await infer(m, prompt, AbortSignal.timeout(40000), (input, output, micros) => {
          budget.settle(id, micros);
          usage = { input, output, micros };
        });
      } catch {
        failed = true;
        if (!usage) stopped.add(m.name);
      }
      console.log(
        JSON.stringify({
          model: m.name,
          round,
          topic,
          ms: Math.round(performance.now() - start),
          usage,
          failed,
          reply: reply ?? null,
          hit: a && b ? !!reply && a.test(reply) && b.test(reply) : undefined,
        }),
      );
    }
  }
  try {
    if (live) {
      const results = await Promise.allSettled(
        voice ? [worker(), worker(), worker(), worker()] : [worker(), worker()],
      );
      for (const r of results) if (r.status === 'rejected') throw r.reason;
    }
    console.log(JSON.stringify({ end: budget.status() }));
    if (stopped.size) process.exitCode = 1;
  } finally {
    budget.close();
  }
}
