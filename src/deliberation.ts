import type { Navi } from './core.ts';
import { idleDelay, pace, resting, silenced } from './policy.ts';
import { localTime, quiet } from './domain.ts';

const minute = 60000;
// Short-lived observations must not turn into a permanent "busy" state.
export function occupied(n: Navi, p: string) {
  const now = n.now();
  if (
    n.row(
      "SELECT 1 FROM tasks WHERE project=? AND closed=0 AND expires>? AND state IN ('working','verifying','applying','saving')",
      p,
      now,
    )
  )
    return '作業進行中';
  const git = n.gitContext;
  if (
    git?.project === p &&
    now - git.checked < 20 * minute &&
    git.items.some((i) => i.at <= now && now - i.at < 20 * minute)
  )
    return 'コミット直後';
  return '';
}
export function consultation(n: Navi, p: string) {
  return !!n.row(
    `SELECT 1 FROM events e WHERE e.project=? AND e.status IN ('unread','pending') AND e.due<=?
 AND (e.expires IS NULL OR e.expires>?) AND (e.origin LIKE 'task-%' OR
 (e.origin LIKE 'report-%' AND (SELECT stage FROM reports WHERE task=CAST(substr(e.origin,8) AS INTEGER) ORDER BY id DESC LIMIT 1) IN ('ask','blocked','review')))`,
    p,
    n.now(),
    n.now(),
  );
}
export function posture(n: Navi, p: string, mode = pace(n, p, 'spark').mode) {
  if (consultation(n, p)) return { mode: 'consult', reason: '回答待ちの開発相談を優先' };
  const busy = occupied(n, p);
  if (busy) return { mode: 'watch', reason: busy };
  if (mode === 'gentle') return { mode: 'gentle', reason: '最近の希望に合わせて控えめに' };
  if (mode !== 'welcome' && n.relationship(p).style === 'listen')
    return { mode: 'listen', reason: '最近は話を聞くことを優先' };
  return { mode, reason: '' };
}

// A quiet hour suppresses contact and lookups, not explicitly enabled overnight reflection.
// Learned preferences may narrow the scope. They never grant a capability.
export function boundaries(n: Navi, p: string) {
  const profile = n.effective(p);
  const time = localTime(n.now(), profile.zone);
  const silent = quiet(time.hour, profile);
  const focus = n.row('SELECT focus FROM settings').focus > n.now();
  const paused = !profile.proactive
    ? '自発行動を停止中'
    : !n.learning(p)
      ? '自動記憶を停止中'
      : silenced(n, p)
        ? '今日の声かけは休止中'
        : '';
  const stop = focus ? '集中中' : paused || (resting(n, p) ? '休息を優先' : '');
  const mode = pace(n, p, 'spark').mode;
  const stance = posture(n, p, mode);
  const delay = stop || idleDelay(n, p, 15, mode);
  const dayStop = stop || (silent ? '静かな時間' : delay);
  const remoteStop = delay || stance.reason;
  return {
    time,
    silent,
    focus,
    paused,
    stop,
    dayStop,
    stance,
    remoteStop,
    lookupStop: dayStop || stance.reason,
  };
}

const week = 7 * 86400000;
export const defaults = { judge: 7, generate: 4, lookup: 4 };
export type Limits = typeof defaults;
export function readLimits(env: NodeJS.ProcessEnv): Limits {
  const cap = (name: string, initial: number, max: number) => {
    const v = env[name];
    if (v === undefined) return initial;
    if (!/^[0-9]+$/.test(v) || Number(v) > max)
      throw Error(name + ' は0〜' + max + 'の整数で指定してください。');
    return Number(v);
  };
  return {
    judge: cap('NAVI_WEEKLY_JUDGMENTS', defaults.judge, 7),
    generate: cap('NAVI_WEEKLY_GENERATIONS', defaults.generate, 7),
    lookup: cap('NAVI_WEEKLY_LOOKUPS', defaults.lookup, 4),
  };
}
export function funds(n: Navi) {
  const since = n.now() - week;
  const usage = n.row(
    'SELECT count(judged) FILTER(WHERE judged>?) j,count(generated) FILTER(WHERE generated>?) g FROM nightUsage',
    since,
    since,
  );
  const web = n.row('SELECT count(*) total,max(at) last FROM probes WHERE at>?', since);
  const meter = (used: number, limit: number) => ({ used, limit, left: Math.max(0, limit - used) });
  return {
    judge: meter(usage.j, n.limits.judge),
    generate: meter(usage.g, n.limits.generate),
    lookup: meter(web.total, n.limits.lookup),
    lastLookup: web.last,
  };
}
export type Depth = 'idle' | 'local' | 'lookup' | 'judge' | 'deep';
export type Task = 'idea' | 'trial' | 'measurement' | 'release' | 'issue' | 'legacy' | 'none';
const labels = {
  idea: '過去の着想と新しい進展',
  trial: '条件で分かれた試行結果',
  measurement: '逆転した測定結果',
  release: '公式リリース',
  issue: '公開後の不具合報告',
  legacy: '旧版の夜間処理',
  none: '待機',
};
const levels = {
  idle: '待機',
  local: '端末内で整理',
  lookup: '公開情報を照会',
  judge: '価値を判定してから考察',
  deep: '仮説を深掘り',
};
export function summary(task: Task, depth: Depth, reason: string) {
  return { task, depth, label: labels[task], level: levels[depth], reason };
}
export function paidPolicy(n: Navi, task: Task, depth: 'judge' | 'deep', strong: boolean) {
  const { judge, generate } = funds(n);
  if (!generate.left) return summary(task, 'local', '生成の週間上限。判定にも費用を使いません。');
  if (depth === 'judge' && !judge.left)
    return summary(task, 'local', '判定の週間上限。生成への直行はしません。');
  if (generate.limit > 1 && generate.left === 1 && !strong)
    return summary(task, 'local', '残り1回は複数の根拠や矛盾した結果の検討に残します。');
  return summary(
    task,
    depth,
    depth === 'judge'
      ? '判定値が0.8以上なら生成します。'
      : strong
        ? '複数の根拠、過去の評価、または条件差を検討します。'
        : '具体的な接点があります。',
  );
}
