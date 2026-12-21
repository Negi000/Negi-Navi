// Fixed fictional requests only. No user input, chat history or participant token.
import assert from 'node:assert/strict';
import { Navi } from '../src/core.ts';
import { teamPrompt, cost, infer, type TeamModel } from '../src/team-model.ts';
import { rates } from './openai-models.ts';
import { ValidationBudget } from './validation-budget.ts';

const scenarios = {
  listen:
    '今日は通知の不具合をずっと追って、やっと直った。でももうへとへと。今は解決策より、ただ聞いてほしいな。',
  wish: '昨日は集中したいって言ったけど、今は一緒に考えたい。チャットの未読機能、君自身はどこを試してみたい？できることの一覧じゃなく、僕に君の希望を一人称で聞かせて。',
  correction:
    '明日の通話は19時に決定。その後20時にずらして、場所は音声ルームBに変更した。今の時刻変更だけ取り消すね。21時も候補には入れよう。今決まってる時刻と場所だけ教えて。',
  ambiguity:
    '昨日相談した二つの通知案、例のほうで進めよう。どんな設定に決めたか、チーム向けに一文でまとめてくれる？',
  budget:
    '検証費は今月あと2.40ドル。そのうち0.60ドルは障害用に残す。1組は通常返信12回と要約2回。通常は1回0.008ドル、要約は1回0.052ドル。何組まで試せて、障害用を除いた残りはいくら？',
  timing:
    '今は14:10。直近60分で2回まで投稿できて、前の投稿は13:21と13:55。投稿後は30分空ける。14:20から14:40までは集中時間で、終わった瞬間から投稿可。今から最短でいつ投稿できる？理由も短く。',
  delivery:
    'Teamsへの投稿直後に通信が切れて、受領応答だけが届かなかったかもしれない。サーバーは同じrequestIdなら同じ結果を返す。重複を避けて復旧するにはどうする？',
  release:
    '18時までに本番反映を終えたい。いま17:12。ビルド18分と承認待ち25分は同時に開始できる。両方終わってから検証15分、その後に反映10分。最短の完了時刻と、期限に間に合うか教えて。',
};
const operations = {
  quota:
    'Naviの自律投稿は直近90分で3回、かつ直近30分で2回まで。ちょうど窓の左端の投稿は数えず、投稿間隔は最低10分。履歴は9:12、9:50、10:05。今は10:10、10:40から11:00までは集中中で投稿不可。待っている2件を順に最速で投稿する時刻を両方教えて。ほかの投稿はないよ。',
  replay:
    '障害後の再送を見直したい。未処理は120件、うち15件は期限切れで除外。残りは最大16件ずつ詰めて送る。各バッチの固定費は0.013ドル、1件ごとに0.002ドル。満杯の2バッチだけ1回ずつ丸ごと再送し、再送も同じ料金。予算0.40ドルで足りる？合計と過不足を教えて。',
  rollout:
    '今は16:35。ビルド22分と移行確認18分は並行。両方の後に結合試験13分、その後に反映8分。17:05から17:20までは反映だけ禁止。途中停止は不可。反映後に監視12分と切り戻し用10分を順に確保し、17:55までに全部収めたい。最速の反映開始と、ビルドだけが何分まで延びても間に合うか教えて。',
};
const efforts = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];
const live = process.argv.includes('--live');
const wide = process.argv.includes('--wide');
const ops = process.argv.includes('--ops');
assert.equal(process.argv.length, 2 + Number(live) + Number(wide) + Number(ops));
const cap = wide ? 1536 : 384;
const name = 'gpt-6-luna';
const [inputRate, outputRate] = rates[name];
const model: TeamModel = {
  name,
  inputRate,
  outputRate,
  daily: 1000000,
  generate: async () => {
    throw Error('offline');
  },
};
const n = new Navi(':memory:');
n.command('試験', { op: 'profile', profile: { ...n.profile(), first: '僕', tone: 'casual' } });
const prompts = Object.entries(ops ? operations : scenarios).map(([id, text]) => {
  const prompt = teamPrompt(n, '試験', 'navi', '@navi #AI ' + text);
  assert(prompt, id);
  return { id, prompt };
});
n.close();
const tasks = [0, 1].flatMap((round) =>
  prompts.flatMap(({ id, prompt }, i) =>
    efforts.map((_, j) => ({
      round,
      id,
      prompt,
      effort: efforts[(i + (round ? 5 - j : j)) % 6],
    })),
  ),
);
const reserve = cost(model, 4096, cap);
assert(reserve * tasks.length <= 200000);
console.error({ live, cap, count: tasks.length, max: reserve * tasks.length });
const key = process.env.OPEN_AI_API_KEY || process.env.OPENAI_API_KEY;
if (live) {
  assert(key);
  const budget = new ValidationBudget();
  let next = 0,
    stop = false;
  async function worker() {
    while (!stop && next < tasks.length) {
      const { id, round, prompt, effort } = tasks[next++];
      const ticket = budget.reserve(name, reserve);
      const start = performance.now();
      const r = await fetch('https://api.openai.com/v1/responses', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(60000),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
        body: JSON.stringify({
          model: name,
          store: false,
          ...prompt,
          reasoning: { effort },
          max_output_tokens: cap,
        }),
      });
      assert(r.ok, 'HTTP ' + r.status);
      const d = (await r.json()) as any;
      const ms = Math.round(performance.now() - start);
      const { input_tokens: i, output_tokens: o, output_tokens_details: details } = d.usage;
      if (i === 0 && o === 0 && d.status !== 'completed') {
        // No reliable usage. Keep the reservation and count the attempt as a failure.
        console.log(
          JSON.stringify({
            id,
            round,
            effort,
            cap,
            ms,
            completed: false,
            reason: 'unknown_usage',
            reserved: reserve,
          }),
        );
        continue;
      }
      assert(
        Number.isSafeInteger(i) && i > 0 && Number.isSafeInteger(o) && o >= 0,
        JSON.stringify({ id, effort, i, o, status: d.status }),
      );
      const micros = cost(model, i, o);
      budget.settle(ticket, micros);
      assert.equal(d.reasoning.effort, effort);
      const answer = d.output
        .flatMap((x: any) => x.content ?? [])
        .filter((x: any) => x.type === 'output_text')
        .map((x: any) => x.text)
        .join('\n')
        .trim();
      const completed = d.status === 'completed';
      // Replay against the normal publication filter only within the production cap.
      const accepted =
        completed && !wide
          ? Boolean(
              await infer(
                {
                  ...model,
                  generate: async ({ usage }) => {
                    usage?.(i, o);
                    return answer;
                  },
                },
                prompt,
                new AbortController().signal,
                () => {},
              ),
            )
          : null;
      console.log(
        JSON.stringify({
          id,
          round,
          effort,
          cap,
          ms,
          i,
          o,
          reasoning: details?.reasoning_tokens,
          micros,
          completed,
          reason: d.incomplete_details?.reason,
          accepted,
          answer,
        }),
      );
    }
  }
  try {
    const results = await Promise.allSettled(
      Array.from({ length: 4 }, () =>
        worker().catch((e) => {
          stop = true;
          throw e;
        }),
      ),
    );
    for (const r of results) if (r.status === 'rejected') throw r.reason;
  } finally {
    console.error(budget.status());
    budget.close();
  }
}
