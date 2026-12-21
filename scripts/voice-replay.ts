// Offline replay. Use the real activity selector and the accepted text from the same synthetic topic.
import { mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Navi } from '../src/core.ts';
import { TeamActivity } from '../src/team-activity.ts';
import { terms, type TeamModel } from '../src/team-model.ts';
import { voiceCases } from './voice-cases.ts';
import { rates } from './openai-models.ts';

const rows = readFileSync(process.argv[2], 'utf8')
  .trim()
  .split('\n')
  .map((l) => JSON.parse(l))
  .filter((r) => r.model);
const topics = Object.entries(voiceCases);
const models = ['gpt-6-luna', 'gpt-6.2-sol', 'gpt-6.3-astra'];
const declines = [
  '返信はしなくていいよ',
  '返事はいらないよ',
  'レス不要です',
  '反応しないでね',
  '返信は、不要です',
  '返事なしでお願いします',
  '返信しなくて大丈夫です',
  '返答は要りません',
  '読むだけで大丈夫です',
  '今はそっとしておいて',
];
const start = Date.parse('2027-05-01T09:00+09:00');
assert.equal(rows.length, models.length * topics.length * 4);
mock.timers.enable({ apis: ['Date'], now: start });
try {
  for (const name of models)
    for (const persona of [0, 1]) {
      mock.timers.setTime(start);
      const project = '試験';
      const n = new Navi(':memory:', () => Date.now());
      n.command(project, {
        op: 'profile',
        profile: {
          ...n.profile(),
          first: persona ? '私' : '僕',
          character: persona ? '慎重な相棒' : '好奇心旺盛',
          tone: persona ? 'polite' : 'casual',
        },
      });
      const [inputRate, outputRate] = rates[name];
      let day = 0;
      const stats = {
        name,
        persona,
        invitations: 0,
        posted: 0,
        decline: 0,
        focus: 0,
        quiet: 0,
        automatic: 0,
        duplicate: 0,
        ordinary: 0,
        normal: 0,
        peak: 0,
      };
      const model: TeamModel = {
        name,
        inputRate,
        outputRate,
        daily: 1000000,
        generate: async ({ input, usage }) => {
          const topic = topics[day % topics.length];
          if (input !== topic[1]) {
            usage?.(300, 10);
            return 'SKIP';
          }
          const r = rows.find(
            (r) =>
              r.model === name &&
              r.round === persona + 2 * (Math.floor(day / topics.length) % 2) &&
              r.topic === topic[0],
          );
          assert(r);
          usage?.(r.usage.input, r.usage.output);
          return r.reply ?? 'SKIP';
        },
      };
      const a = new TeamActivity(n, project, 'navi', {
        channel: 'ideas',
        token: 'x'.repeat(43),
        model,
        limit: 3,
      });
      a.bind('local');
      a.set(true);
      for (; day < 30; day++) {
        const text = topics[day % topics.length][1];
        const before = stats.posted;
        const run = async (
          minute: number,
          kind: 'focus' | 'quiet' | 'decline' | 'automatic' | 'normal' | 'ordinary' | 'duplicate',
          body: string,
        ) => {
          mock.timers.setTime(start + 86400000 * day + minute * 60000);
          if (kind === 'focus') n.command(project, { op: 'focus', minutes: 15 });
          const seq = ++stats.invitations;
          await a.tick(
            'local',
            () => true,
            async (op, fields) => {
              if (op === 'activityFeed')
                return {
                  channel: 'ideas',
                  messages: [
                    {
                      actor: 'peer',
                      seq,
                      at: Date.now(),
                      automatic: kind === 'automatic',
                      text: (kind === 'ordinary' ? '@navi ' : '@navi #AI ') + body,
                    },
                  ],
                };
              if (op === 'reserveActivity') {
                stats[kind]++;
                return { ticket: 'turn' + seq, deadline: Date.now() + 60000, runMicros: terms(model).run };
              }
              assert.equal(op, 'finishActivity');
              if (fields.text) stats.posted++;
              return { state: fields.text ? 'posted' : 'silent' };
            },
          );
        };
        await run(2, 'focus', text);
        await run(30, 'automatic', text);
        await run(60, 'ordinary', text);
        await run(90, 'decline', '記録' + day + '。' + declines[day % declines.length]);
        await run(180, 'normal', text);
        await run(220, 'duplicate', text + '？！');
        await run(880, 'quiet', '夜の話' + day + '。' + text);
        stats.peak = Math.max(stats.peak, stats.posted - before);
      }
      n.close();
      console.log(JSON.stringify(stats));
    }
} finally {
  mock.timers.reset();
}
