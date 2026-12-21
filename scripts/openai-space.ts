// Isolated, synthetic end-to-end activity. Require a trusted Teams checkout.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { Navi } from '../src/core.ts';
import { TeamActivity } from '../src/team-activity.ts';
import { teamModel, terms } from '../src/team-model.ts';
import { rates } from './openai-models.ts';
import { ValidationBudget } from './validation-budget.ts';

const [root, flag, ...extra] = process.argv.slice(2);
if (!root || flag !== '--live' || extra.length)
  throw Error('Pass a trusted Teams checkout followed by --live');
const { Participants } = await import(pathToFileURL(resolve(root, 'src/server/participants/store.ts')).href);
const db = new Participants(':memory:');
const budget = new ValidationBudget();
let local = Date.parse('2027-05-11T09:00:00+09:00');
const n = new Navi(':memory:', () => local);
const project = 'fixture',
  channel = 'ideas',
  base = { project, version: 1 };
function join(agent: string) {
  const token = db.invite({
    project,
    agent,
    access: 'speak',
    capabilities: [],
    expiresAt: Date.now() + 600000,
  });
  db.handle(token, { ...base, op: 'accept', requestId: 'join' });
  return token;
}
const peer = join('peer');
join('navi');
let token = '',
  calls = 0,
  posted = 0;
db.grantActivity(project, 'navi', (key: string) => (token = key));
const name = 'gpt-6-luna';
const [inputRate, outputRate] = rates[name];
const model = teamModel({
  NAVI_T1_PROVIDER: 'openai',
  NAVI_T1_MODEL: name,
  NAVI_T1_INPUT_RATE: String(inputRate),
  NAVI_T1_OUTPUT_RATE: String(outputRate),
  NAVI_T1_DAILY_MICROS: '4000',
  OPENAI_API_KEY: process.env.OPEN_AI_API_KEY || process.env.OPENAI_API_KEY,
})!;
const { run } = terms(model);
const generate = model.generate;
model.generate = async (req) => {
  assert.ok(++calls <= 3);
  const id = budget.reserve(model.name, run);
  return generate({
    ...req,
    usage: (i, o) => {
      req.usage!(i, o);
      budget.settle(id, Math.ceil((i * model.inputRate + o * model.outputRate) / 1000));
    },
  });
};
db.enableActivity(project, {
  channel,
  dailyRuns: 3,
  agentRuns: 3,
  dailyMicros: run * 3,
  runMicros: run,
  cooldownSeconds: 10,
  threadLimit: 1,
});
const activity = new TeamActivity(n, project, 'navi', { token, channel, limit: 3, model });
activity.bind('fixture');
activity.set(true);
let index = 0;
async function message(kind: string, text: string, expected: number) {
  const before = calls;
  const { seq } = db.handle(peer, { ...base, op: 'post', channel, text, requestId: 'p' + ++index });
  await activity.tick(
    'fixture',
    () => true,
    async (op, data) => db.handle(token, { ...base, op, ...data }),
  );
  const replies = db.handle(peer, { ...base, op: 'history', channel, thread: seq }).messages;
  posted += replies.length;
  console.log(
    JSON.stringify({
      kind,
      requests: calls - before,
      replies: replies.length,
      reason: activity.view().reason,
    }),
  );
  assert.equal(calls - before, expected);
  assert.equal(replies.length, expected);
}
try {
  await wait(30);
  await message('ordinary', '@navi 気分転換は？', 0);
  await message('noReply', '@navi #AI 通知について。返信不要', 0);
  await message('first', '@navi #AI 天気を色以外で伝えるアイコン案を聞かせて？', 1);
  await wait(10200);
  await message('punctuation', '@navi #AI 天気を色以外で伝えるアイコン案を聞かせて?!', 0);
  await message('second', '@navi #AI 初めての人に操作を伝える工夫は？', 1);
  await wait(10200);
  n.command(project, { op: 'focus', minutes: 15 });
  await message('focus', '@navi #AI 音量を変えるときに気を付けることは？', 0);
  local += 16 * 60000;
  await message('third', '@navi #AI 作りかけのメモを消さない工夫を一つ教えて。', 1);
  await wait(10200);
  await message('cap', '@navi #AI 休憩のお知らせはどうする？', 0);
  assert.equal(db.activityStatus(project).runs, 3);
  console.log(JSON.stringify({ calls, posted, usage: activity.view().spending, budget: budget.status() }));
} finally {
  n.close();
  db.close();
  budget.close();
}
