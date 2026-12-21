// No personal database, participant tokens, tools, or message delivery.
import { writeFileSync } from 'node:fs';
import { ValidationBudget, stateDir } from './validation-budget.ts';
import { join } from 'node:path';
import { Navi } from '../src/core.ts';
import { infer, teamModel, teamPrompt, terms } from '../src/team-model.ts';

const args = process.argv.slice(2);
const live = args.length === 1 && args[0] === '--live';
if (args.length && !live) throw Error('Expected no arguments or --live');
const limit = 10000;
const model = teamModel({
  NAVI_T1_PROVIDER: 'openai',
  NAVI_T1_MODEL: 'gpt-4.1-mini',
  // Conservative planning rates, not a prediction of the provider invoice.
  NAVI_T1_INPUT_RATE: '1000',
  NAVI_T1_OUTPUT_RATE: '4000',
  NAVI_T1_DAILY_MICROS: String(limit),
  OPENAI_API_KEY: live ? (process.env.OPENAI_API_KEY ?? process.env.OPEN_AI_API_KEY) : 'offline',
})!;
const n = new Navi(':memory:');
try {
  const prompt = teamPrompt(
    n,
    '試験',
    'navi',
    '@navi #AI 架空の歩数で相棒の表情が変わる試作を考えています。最初に何を確かめたい？',
  );
  if (!prompt) throw Error('Invalid fixture');
  const { name, run } = terms(model);
  console.log(JSON.stringify({ model: name, live, estimatedMaxMicros: run, limit, input: prompt.input }));
  if (live) {
    const budget = new ValidationBudget();
    try {
      const id = budget.reserve(name, run, 'trial');
      // Claim the one authorized attempt before any network I/O, including failures.
      writeFileSync(join(stateDir, 'openai-trial-1.started'), new Date().toISOString(), {
        flag: 'wx',
        mode: 0o600,
      });
      const answer = await infer(
        model,
        prompt,
        AbortSignal.timeout(45000),
        (input, output, estimatedMicros) => {
          budget.settle(id, estimatedMicros);
          console.log(JSON.stringify({ input, output, estimatedMicros }));
        },
      );
      console.log(JSON.stringify({ reply: answer ?? null }));
    } finally {
      budget.close();
    }
  }
} finally {
  n.close();
}
