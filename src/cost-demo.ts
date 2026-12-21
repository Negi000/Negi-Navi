// Example prices and token sizes are scenario parameters, never a provider invoice.
import { Navi } from './core.ts';
import { dialogueUsage } from './dialogue.ts';
export async function month(turnsPerDay: number, inputRate = 1, outputRate = 4) {
  let now = Date.parse('2027-01-01T10:00+09:00'),
    calls = 0,
    chars = 0,
    outputCap = 0,
    local = 0,
    limited = 0,
    reserved = 0;
  const n = new Navi(
    ':memory:',
    () => now,
    async (r) => {
      calls++;
      chars += r.input.length + r.instructions.length;
      outputCap += r.cap ?? 0;
      return 'まずは操作の回数を比べてみよう。';
    },
  );
  n.gemini = n.provider;
  try {
    for (let d = 0; d < 30; d++) {
      for (let j = 0; j < turnsPerDay; j++) {
        const before = calls;
        const user = [
          '散歩してきたよ',
          '画面の操作方法を比較して',
          'ありがとう',
          '配色の選び方を教えて',
          'UIの設計で迷ってるんだ',
          'この機能の進め方を相談したい',
        ][j % 6];
        const r = await n.chat('ホーム', user, true, false, j % 2 === 1, {});
        if (before === calls) local++;
        if ('route' in r && String(r.route).includes('利用枠に到達')) limited++;
        if ('route' in r && String(r.route).includes('相談用に最後')) reserved++;
        now += 60000;
      }
      now += 86400000 - turnsPerDay * 60000;
    }
    const usage = dialogueUsage(n);
    const estimate = (input: number, output: number) =>
      Number(((calls * (input * inputRate + output * outputRate)) / 1e6).toFixed(5));
    return {
      turnsPerDay,
      turns: 30 * turnsPerDay,
      calls,
      local,
      limited,
      reserved,
      chars,
      outputCap,
      monthlyLimit: usage.monthly,
      usdAt1000In150Out: estimate(1000, 150),
      usdAt3000In300Out: estimate(3000, 300),
    };
  } finally {
    n.close();
  }
}
if (import.meta.main) {
  const input = Number(process.env.PRICE_INPUT ?? 1),
    output = Number(process.env.PRICE_OUTPUT ?? 4);
  if (![input, output].every((x) => Number.isFinite(x) && x >= 0))
    throw Error('単価には0以上の数値を指定してください。');
  const scenarios = [];
  for (const turns of [0, 6, 24]) scenarios.push(await month(turns, input, output));
  console.log(JSON.stringify({ exampleUsdPerMillion: { input, output }, scenarios }, null, 2));
}
