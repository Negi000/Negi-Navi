// A timing vote describes the interruption, never the quality of the underlying idea.
import type { Behavior } from './behavior.ts';
import {
  dimension,
  supportIntent,
  adapt,
  check,
  choice,
  localTime,
  number,
  quiet,
  type Lesson,
} from './domain.ts';
import { personalize } from './learning.ts';
const minute = 60000,
  day = 1440 * minute;
export const kinds = { spark: 'アイデア', rhythm: '朝夕の声かけ', report: '開発の相談・報告' };
export type Kind = keyof typeof kinds;
export const ratings = {
  good: 'ちょうどよかった',
  later: '今じゃなくてよかった',
  less: 'そこまでしなくていい',
  soon: 'もっと早く知りたい',
};
export function category(origin: string): Kind | undefined {
  if (origin === 'spark') return 'spark';
  if (origin.startsWith('rhythm-')) return 'rhythm';
  if (origin.startsWith('report-') || origin.startsWith('task-')) return 'report';
}
export function actionable(n: Behavior, origin: string) {
  return (
    origin.startsWith('report-') &&
    ['ask', 'blocked', 'review'].includes(
      n.row('SELECT stage FROM reports WHERE task=? ORDER BY id DESC LIMIT 1', Number(origin.slice(7)))
        ?.stage,
    )
  );
}
export function priority(origin: string, n: Behavior) {
  if (actionable(n, origin)) return 0.5;
  if (origin === 'reminder') return 0;
  if (origin.startsWith('report-')) return 1;
  if (origin.startsWith('task-')) return 2;
  if (origin.startsWith('wait-')) return 3;
  return 4;
}
// Precedence and the on-screen explanation must use the same applied lessons.
export function persona(n: Behavior, project?: string, sources?: Record<string, string>) {
  const note = (label: string) => (lesson: Lesson) => {
    if (sources) sources[dimension(lesson)] = label;
  };
  const active = n.rows("SELECT lesson FROM proposals WHERE status='active'").map((r) => r.lesson as Lesson);
  const base = n.profile();
  if (!project) return adapt(base, active);
  const traits = n.rows(
    'SELECT name,value,source FROM memories JOIN traits ON memory=memories.id WHERE project=?',
    project,
  );
  const inferred = traits.filter((t) => t.source === '自動・反応2回');
  const guessed = personalize(base, inferred, note('反応から推測'));
  active.forEach(note('承認した成長'));
  const scoped = personalize(
    adapt(guessed, active),
    traits.filter((t) => t.source !== '自動・反応2回'),
    note('案件の記憶'),
  );
  const today = localTime(n.now(), base.zone).day;
  const settings = n
    .rows('SELECT lesson FROM dayStyle WHERE project=? AND day=?', project, today)
    .map((r) => r.lesson as Lesson);
  settings.forEach(note('今日の指定'));
  return adapt(scoped, settings);
}
export function personaSummary(n: Behavior, p: string) {
  const sources = { tone: '基本人格', style: '基本人格' };
  const profile = persona(n, p, sources);
  const tone = profile.tone === 'polite' ? '敬語' : 'タメ口';
  const style = profile.style === 'brief' ? '短く' : profile.style === 'steps' ? '番号付き' : '標準';
  return tone + '（' + sources.tone + '）・' + style + '（' + sources.style + '）';
}
export function explicitRest(text: string) {
  if (
    /^今日(?:は|だけ|だけは)[、 ]?(?:静かにして|そっとして|通知を休んで|声をかけないで)(?:ほしい|ください|ね)?[。！!]*$/.test(
      text,
    )
  )
    return 'pause';
  if (/^(?:通知を再開|声かけを再開)[。！!]*$/.test(text)) return 'resume';
}
export function scopedWish(text: string) {
  const match = text.match(/^この(?:案件|プロジェクト)(?:では|は|だけは)[、 ]?(.+)$/);
  return match ? dayInstruction('今日は' + match[1]) : undefined;
}
export function dayInstruction(text: string) {
  const m = text.match(
    /^今日(?:だけ|は|だけは)?[、 ]?(敬語|タメ口|短く|番号付き)(?:で|がいい|して|答えて|で話して|でお願い|で話してほしい)?[。！!]*$/,
  );
  if (m)
    return ({ 敬語: 'polite', タメ口: 'casual', 短く: 'brief', 番号付き: 'steps' } as const)[
      m[1] as '敬語' | 'タメ口' | '短く' | '番号付き'
    ];
}
export function pace(n: Behavior, project: string, kind: Kind) {
  const votes = n.rows(
    'SELECT rating,at FROM timing WHERE project=? AND kind=? AND at>? ORDER BY at DESC,event DESC LIMIT 6',
    project,
    kind,
    n.now() - 30 * day,
  );
  const count = (key: string) => votes.filter((v) => v.rating === key).length;
  const positive = count('good') + count('soon');
  const adverse = count('less') + count('later');
  const pause =
    kind !== 'report' &&
    votes.filter((v) => v.rating === 'less' && v.at > n.now() - 7 * day).length >= 2 &&
    adverse - positive >= 2;
  const mode = pause
    ? 'rest'
    : adverse - positive >= 2
      ? 'gentle'
      : count('soon') - adverse >= 2
        ? 'welcome'
        : 'normal';
  const label =
    mode === 'rest'
      ? '自主的な準備も休む'
      : mode === 'gentle'
        ? kind === 'spark'
          ? '企画にだけ残す'
          : '声かけを控えめに'
        : mode === 'welcome'
          ? '早めに検討'
          : '標準';
  return { kind, label, mode, count: votes.length, positive, adverse };
}
export function rate(n: Behavior, project: string, id: unknown, rating: unknown) {
  const event = number(id);
  const item = n.row(
    "SELECT origin FROM events WHERE id=? AND project=? AND (sent IS NOT NULL OR status='prepared') AND due>? AND status NOT IN ('expired','cancelled')",
    event,
    project,
    n.now() - 30 * day,
  );
  const kind = item && category(item.origin);
  check(kind && !n.row('SELECT 1 FROM paused WHERE project=?', project), 'この声かけは評価できません。');
  if (rating === 'undo') n.run('DELETE FROM timing WHERE event=?', event);
  else {
    const value = choice(rating, Object.keys(ratings));
    n.run(
      'INSERT INTO timing(event,project,kind,rating,at) VALUES(?,?,?,?,?) ON CONFLICT(event) DO UPDATE SET rating=excluded.rating,at=excluded.at WHERE rating!=excluded.rating',
      event,
      project,
      kind,
      value,
      n.now(),
    );
  }
  return 'この案件の「' + kinds[kind as Kind] + '」だけに反映します。';
}
export function timingMessage(user: string) {
  return user.match(
    /^(?:さっきの|今の|この)(通知|声かけ|提案|開発報告|朝の声かけ|夜の声かけ)[は、 ]*(ちょうどよかった|助かった|今じゃなくてよかった|そこまでしなくていい|もっと早く知りたい)(?:よ|です)?[。！!]*$/,
  );
}
export function feedbackFor(n: Behavior, p: string, user: string) {
  const match = timingMessage(user);
  if (!match) return;
  const kind =
    match[1] === '提案'
      ? 'spark'
      : match[1] === '開発報告'
        ? 'report'
        : match[1].includes('の声')
          ? 'rhythm'
          : null;
  const candidates = n
    .rows(
      "SELECT id,origin FROM events WHERE project=? AND sent>=? AND status IN ('unread','read')",
      p,
      n.now() - 360 * minute,
    )
    .filter((e) => !kind || category(e.origin) === kind);
  if (candidates.length === 1 && !category(candidates[0].origin))
    return 'この通知はタイミング学習の対象外です。';
  if (candidates.length !== 1)
    return 'どの声かけか特定できないので、学習は保留します。「成長」から選べます。';
  const value =
    match[2] === '助かった'
      ? 'good'
      : Object.keys(ratings).find((k) => ratings[k as keyof typeof ratings] === match[2]);
  return rate(n, p, candidates[0].id, value);
}
function recent(n: Behavior, p: string) {
  return n
    .rows(
      `SELECT e.id,e.origin,e.sent,e.due,e.status,t.rating FROM events e LEFT JOIN timing t ON t.event=e.id
 WHERE e.project=? AND (e.sent IS NOT NULL OR (e.status='prepared' AND e.expires>?)) AND e.due>? AND e.status NOT IN ('cancelled','expired')
 AND (e.origin='spark' OR e.origin LIKE 'rhythm-%' OR e.origin LIKE 'report-%' OR e.origin LIKE 'task-%')
 ORDER BY COALESCE(e.sent,e.due) DESC,e.id DESC LIMIT 12`,
      p,
      n.now(),
      n.now() - 30 * day,
    )
    .map((e) => ({ ...e, kind: category(e.origin)! }));
}
export function silenced(n: Behavior, p: string) {
  const today = localTime(n.now(), n.profile().zone).day;
  return !!n.row('SELECT 1 FROM dayQuiet WHERE project=? AND day=?', p, today);
}
export function resting(n: Behavior, p: string) {
  if (silenced(n, p)) return true;
  // Bound by the actual rest window, not by how many messages were exchanged.
  const turns = n.rows(
    'SELECT user FROM turns WHERE project=? AND at>? AND at<=? ORDER BY at DESC,id DESC',
    p,
    n.now() - 360 * minute,
    n.now(),
  );
  for (const { user } of turns) {
    if (explicitRest(user) === 'pause') continue;
    if (/^(もう大丈夫|休憩終わり|作業再開|もう元気|通知を再開|声かけを再開)[。！!]*$/.test(user)) break;
    if (supportIntent(user)) return true;
    const text = user
      .replace(/「[^」]*」|『[^』]*』/g, '')
      .replace(/お疲れ(?:さま|様)?|疲れて(?:い)?ない|忙しく(?:は)?ない|しんどくない/g, '');
    if (
      text
        .split(/[。、！!]/)
        .some(
          (part: string) =>
            supportIntent(part.trim()) ||
            (!/[？?]/.test(part) &&
              /疲れ|しんど|忙し|余裕がない|そっとして|聞いてほしい|休みたい|もう寝|おやすみ|今日はここまで|静かにして/.test(
                part,
              )),
        )
    )
      return true;
  }
  return false;
}
export function idle(n: Behavior, p: string, kind: Kind, baseline: number) {
  if (resting(n, p)) return '休息を優先';
  return idleDelay(n, p, baseline, pace(n, p, kind).mode);
}
export function idleDelay(n: Behavior, p: string, baseline: number, mode: ReturnType<typeof pace>['mode']) {
  if (mode === 'rest') return '先回りを休止中';
  const elapsed =
    n.now() - (n.row('SELECT at FROM turns WHERE project=? ORDER BY id DESC LIMIT 1', p)?.at ?? -Infinity);
  const delay = mode === 'welcome' ? Math.min(baseline, 5) : mode === 'gentle' ? 60 : baseline;
  if (elapsed < delay * minute) return '会話直後';
  return '';
}
// Count today in local time, but measure cooldown across midnight and restarts.
export function notificationStats(n: Behavior, dayKey: string, channel: 'local' | 'phone' = 'local') {
  return n.row(
    'SELECT count(CASE WHEN day=? THEN 1 END) total,max(sent) last FROM noticeUsage WHERE channel=? AND sent>=?',
    dayKey,
    channel,
    n.now() - 2 * day,
  );
}
export function decisions(n: Behavior, p: string) {
  const profile = n.effective(p);
  const today = localTime(n.now(), profile.zone);
  const daily = n.rows('SELECT lesson FROM dayStyle WHERE project=? AND day=?', p, today.day);
  const pause = n.row('SELECT 1 FROM paused WHERE project=?', p);
  const count = notificationStats(n, today.day);
  const reason = silenced(n, p)
    ? '今日の声かけは休止中'
    : pause
      ? '自動記憶を停止中'
      : !profile.proactive
        ? '自発的な声かけを停止中'
        : n.row('SELECT focus FROM settings').focus > n.now()
          ? '集中中'
          : quiet(today.hour, profile)
            ? '静かな時間'
            : count.total >= profile.daily
              ? '今日の通知上限'
              : count.last != null && n.now() - count.last < profile.cooldown * minute
                ? '通知間隔を確保中'
                : idle(n, p, 'spark', 15);
  return {
    reason: reason || '根拠のある候補がなければ待機',
    today: daily.map((x) => x.lesson),
    ratings,
    kinds,
    policies: Object.keys(kinds).map((k) => pace(n, p, k as Kind)),
    recent: pause ? [] : recent(n, p),
  };
}
