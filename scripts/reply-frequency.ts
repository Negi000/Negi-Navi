// Synthetic invitations. Exercise the real Navi selection, consent and budget code without network I/O.
import { mock } from 'node:test';
import { Navi } from '../src/core.ts';
import { TeamActivity } from '../src/team-activity.ts';
import { terms, type TeamModel } from '../src/team-model.ts';
import assert from 'node:assert/strict';
const day = 86400000,
  start = Date.parse('2027-05-01T09:00+09:00');
mock.timers.enable({ apis: ['Date'], now: start });
const questions = [
  '画面の配色はどう思う',
  '歩数をどう表示する',
  '再起動の試験は何から',
  '通知をどうまとめる',
  '休憩に何を聴く',
  '何から試作する',
  '何を記録する',
  '予算の確認はいつ',
];
for (const limit of [1, 3, 5]) {
  mock.timers.setTime(start);
  const n = new Navi(':memory:', () => Date.now());
  const project = '試験';
  const model: TeamModel = {
    name: 'fixture',
    inputRate: 750,
    outputRate: 4500,
    daily: 100000,
    generate: async ({ input, usage }) => {
      usage?.(300, 60);
      return 'まずは一つ確認したいな。' + input.replace(/[！？?!]+$/u, '') + 'という点だね。';
    },
  };
  const config = { channel: 'ideas', token: 'x'.repeat(43), limit, model };
  const activity = new TeamActivity(n, project, 'navi', config);
  activity.bind('local');
  activity.set(true);
  const stats = {
    limit,
    roots: 0,
    calls: 0,
    posted: 0,
    unique: 0,
    punctuation: 0,
    noReply: 0,
    focus: 0,
    quiet: 0,
    capped: 0,
  };
  const counts: number[] = [];
  for (let d = 0; d < 30; d++) {
    let before = stats.posted;
    const run = async (
      minutes: number,
      body: string,
      kind: 'unique' | 'punctuation' | 'noReply' | 'focus' | 'quiet',
    ) => {
      mock.timers.setTime(start + day * d + 60000 * minutes);
      const seq = ++stats.roots;
      if (kind === 'focus') n.command(project, { op: 'focus', minutes: 15 });
      await activity.tick(
        'local',
        () => true,
        async (op, fields) => {
          if (op === 'activityFeed')
            return {
              channel: config.channel,
              messages: [{ actor: 'peer', at: Date.now(), seq, text: '@navi #AI ' + body }],
            };
          if (op === 'reserveActivity') {
            stats.calls++;
            stats[kind]++;
            return { ticket: 'turn' + seq, deadline: Date.now() + 60000, runMicros: terms(model).run };
          }
          assert.equal(op, 'finishActivity');
          if (fields.text) stats.posted++;
          return { state: fields.text ? 'posted' : 'silent' };
        },
      );
      if (activity.view().reason.includes('使い切')) stats.capped++;
    };
    const q = (i: number) => '試作' + (d + 1) + 'の' + questions[(d + i) % questions.length];
    await run(2, q(4) + '？', 'focus');
    await run(30, q(0) + '？', 'unique');
    await run(35, q(0) + '?!', 'punctuation');
    await run(90, 'この話は返信は不要です', 'noReply');
    await run(160, q(1) + '？', 'unique');
    await run(330, q(2) + '？', 'unique');
    await run(540, q(3) + '？', 'unique');
    await run(880, q(5) + '？', 'quiet');
    counts.push(stats.posted - before);
  }
  assert.equal(stats.focus + stats.quiet + stats.noReply, 0);
  console.log(JSON.stringify({ ...stats, mean: stats.posted / 30, max: Math.max(...counts) }));
  n.close();
}
mock.timers.reset();
