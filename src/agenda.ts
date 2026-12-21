import { personaSummary } from './policy.ts';
import { localTime } from './domain.ts';
import { randomUUID } from 'node:crypto';
import type { Navi } from './core.ts';
import { boundaries, funds, summary } from './deliberation.ts';
import { nightPlan } from './night.ts';
import { lookupPlan, explore } from './research.ts';

// Both the screen and the scheduler ask this question without reserving a call.
// Projects share capacity, never raw excerpts. Explicit user requests use their own route.
export function agenda(n: Navi, p: string, allowLookup = true) {
  const { time, remoteStop, dayStop, stance } = boundaries(n, p);
  const engine = n.nightEngine?.project === p ? n.nightEngine : undefined;
  if (n.row('SELECT 1 FROM cycle WHERE expires>?', n.now()))
    return summary('none', 'idle', '外部処理中のため、次の判定を待ちます。');
  if (remoteStop) return summary('none', !dayStop && stance.reason ? 'local' : 'idle', remoteStop);
  const night = engine && time.hour >= 3 && time.hour < 8 ? nightPlan(n, engine) : undefined;
  if (night?.job) return night.decision;
  const lookup = allowLookup && n.research?.project === p ? lookupPlan(n, p) : undefined;
  if (lookup?.target) return lookup.decision;
  if (night) return night.decision;
  if (lookup) return lookup.decision;
  return summary('none', 'idle', dayStop || '今は外部に問い合わせる必要がありません。');
}
export function mindView(n: Navi, p: string) {
  const decision = agenda(n, p);
  const { judge, generate, lookup } = funds(n);
  const time = localTime(n.now(), n.profile().zone);
  const previous = n.row(
    'SELECT u.task,r.result FROM nightUsage u JOIN reasoning r ON r.day=u.day WHERE u.day=? AND r.project=?',
    time.day,
    p,
  );
  const last = previous ? summary(previous.task, 'local', previous.result) : undefined;
  const title = decision.task === 'none' ? decision.level : decision.label + ' ・ ' + decision.level;
  return {
    ...decision,
    persona: personaSummary(n, p),
    judge,
    generate,
    lookup,
    title,
    last,
    usage:
      '直近7日　判定 ' +
      judge.used +
      '/' +
      judge.limit +
      ' 回 ・ 生成 ' +
      generate.used +
      '/' +
      generate.limit +
      ' 回 ・ 公開照会 ' +
      lookup.used +
      '/' +
      lookup.limit +
      ' 回',
  };
}
export async function runCycle(n: Navi, allowLookup = true) {
  const projects = new Set([n.nightEngine?.project, allowLookup ? n.research?.project : undefined]);
  const token = randomUUID();
  const work = n.tx(() => {
    for (const p of projects) {
      if (!p) continue;
      const plan = agenda(n, p, allowLookup);
      if (plan.depth === 'local' || plan.depth === 'idle') continue;
      // The lease exceeds the combined provider timeouts. Charges are separately
      // committed by each executor before I/O and survive an expired lease.
      n.run('INSERT OR REPLACE INTO cycle(id,token,expires) VALUES(1,?,?)', token, n.now() + 120000);
      return plan;
    }
  });
  if (!work) return;
  try {
    if (work.depth === 'lookup') await explore(n);
    else await n.think();
  } finally {
    n.run('DELETE FROM cycle WHERE token=?', token);
  }
}
