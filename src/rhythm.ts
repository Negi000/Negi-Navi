import type { Option } from './attention.ts';
import { occupied, consultation } from './daytime.ts';
import { notificationStats, idle, pace, resting, type Kind } from './policy.ts';
import type { Navi } from './core.ts';
import { localTime, quiet } from './domain.ts';

const minute = 60000,
  dayMs = 1440 * minute;
export type Link = {
  project: string;
  topic: string;
  host: string;
  active: number;
  tested: number;
  sinceId: number;
  pausedUntil: number;
  adaptive: number;
  startHour: number;
  endHour: number;
  limitDaily: number;
  updated: number;
};
const median = (a: number[]) => a.sort((x, y) => x - y)[Math.floor(a.length / 2)];
const fmt = (m: number) =>
  String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');

// Coarse work patterns, not inferred sleep or device presence. Never count automated imports.
export function rhythm(n: Navi, link: Pick<Link, 'project' | 'adaptive' | 'startHour' | 'endHour'>) {
  const now = n.now(),
    zone = n.profile().zone;
  const clock = new Intl.DateTimeFormat('sv-SE', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  function local(t: number) {
    const [date, time] = clock.format(t).replace(',', '').split(' ');
    const [h, m] = time.split(':').map(Number);
    const weekday = new Date(date + 'T12:00:00Z').getUTCDay();
    return { date, m: h * 60 + m, weekend: weekday === 0 || weekday === 6 };
  }
  const today = local(now);
  const starts = new Map<string, number>(),
    ends = new Map<string, number>();
  const project = link.project;
  const times = n
    .rows(
      'SELECT at FROM turns WHERE project=? AND at>=? AND at<=? ORDER BY at DESC LIMIT 2000',
      project,
      now - 28 * dayMs,
      now,
    )
    .map((r) => r.at);
  const git = n.gitContext;
  if (git?.project === project && now - git.checked < 20 * minute)
    times.push(...git.items.map((i) => i.at).filter((t) => t >= now - 28 * dayMs && t <= now));
  for (const t of times) {
    const { date, m, weekend } = local(t);
    if (date === today.date || weekend !== today.weekend) continue;
    if (m >= 5 * 60 && m < 16 * 60) starts.set(date, Math.min(starts.get(date) ?? 1440, m));
    if (m >= 16 * 60) ends.set(date, Math.max(ends.get(date) ?? 0, m));
  }
  function estimate(samples: Map<string, number>, manual: number, offset: number) {
    const values = [...samples.values()],
      mid = median(values);
    const learned =
      !!link.adaptive && values.length >= 4 && median(values.map((v) => Math.abs(v - mid))) <= 75;
    const minutes = learned ? Math.min(23 * 60 + 45, Math.round((mid + offset) / 15) * 15) : manual * 60;
    return { minutes, time: fmt(minutes), days: values.length, learned };
  }
  return {
    morning: estimate(starts, link.startHour, 0),
    evening: estimate(ends, link.endHour, 45),
    weekend: today.weekend,
    now: today.m,
  };
}

export function hold(n: Navi, l: Link, reminder = false, kind: Kind = 'rhythm', actionable = false) {
  const now = n.now(),
    p = n.effective(l.project);
  if (!l.active || l.pausedUntil > now) return 'スマホ通知を休止中';
  if (n.row('SELECT focus FROM settings').focus > now) return '集中中';
  if (quiet(localTime(now, p.zone).hour, p)) return '静かな時間';
  if (reminder) return '';
  if (!p.proactive || !n.learning(l.project)) return '自発的な声かけを停止中';
  const policy = pace(n, l.project, kind);
  const urgent = kind === 'report' && (policy.mode === 'welcome' || (actionable && policy.mode !== 'gentle'));
  const defer = urgent ? (resting(n, l.project) ? '休息を優先' : '') : idle(n, l.project, kind, 20);
  if (defer) return defer;
  if (kind === 'spark' && policy.mode === 'gentle') return '企画にだけ残す';
  if (!urgent) {
    const busy = occupied(n, l.project);
    if (busy) return busy;
    if (kind !== 'report' && consultation(n, l.project)) return '回答待ちの開発相談を優先';
  }
  const { day } = localTime(now, p.zone);
  const stats = notificationStats(n, day, 'phone');
  if (stats.total >= Math.min(p.daily, l.limitDaily)) return '今日の上限';
  if (stats.last != null && now - stats.last < Math.max(p.cooldown, urgent ? 0 : 120) * minute)
    return '通知間隔を確保中';
  return '';
}

export function routine(n: Navi, options: Option[], now: number, day: string) {
  const l: Link = n.row('SELECT * FROM mobile WHERE active=1');
  if (!l || hold(n, l)) return;
  const p = l.project,
    profile = n.effective(p),
    polite = profile.tone === 'polite';
  if (
    n.row(
      "SELECT 1 FROM events WHERE status='unread' AND (expires IS NULL OR expires>?) AND id>? AND project=? AND sent>?",
      now,
      l.sinceId,
      p,
      now - 3 * 3600000,
    )
  )
    return;
  if (
    n.row(
      "SELECT 1 FROM noticeUsage WHERE channel='local' AND sent>?",
      now - Math.max(120, profile.cooldown) * minute,
    )
  )
    return;
  const r = rhythm(n, l);
  const start = r.now >= r.morning.minutes && r.now < r.morning.minutes + 60;
  const end = r.now >= r.evening.minutes && r.now < r.evening.minutes + 90;
  if (!start && !end) return;
  const origin = start ? 'rhythm-start' : 'rhythm-end';
  if (n.row('SELECT 1 FROM events WHERE project=? AND day=? AND origin=?', p, day, origin)) return;
  const diary = n.rows(
    'SELECT at,stage FROM diary WHERE project=? AND at>=? AND at<=? ORDER BY at DESC,turn DESC LIMIT 60',
    p,
    now - 40 * 3600000,
    now,
  );
  const git = n.gitContext;
  const changes =
    git?.project === p && now - git.checked < 20 * minute
      ? git.items.filter((i) => i.at >= now - 40 * 3600000 && i.at <= now)
      : [];
  const isToday = (at: number) => localTime(at, profile.zone).day === day;
  const today = diary.filter((d) => isToday(d.at));
  const commits = changes.filter((c) => isToday(c.at));
  let text = '';
  if (start) {
    if (today.length || commits.length) return;
    const recent = diary[0];
    if (recent?.stage === 'stuck')
      text = polite
        ? 'この前の続きは、うまくいかない条件を一つ書き出すところから始めませんか？'
        : 'この前つまずいたところ、今日は再現できる条件を一つだけ探してみない？';
    else if (recent?.stage === 'next')
      text = polite
        ? '前に決めた次の一歩から始めませんか。最初の5分だけでも十分です。'
        : 'やってみたいって言ってた次の一歩、まずは5分だけ一緒に進めようか。';
    else if (recent || changes.length)
      text = polite
        ? 'この前の作業の続き、今日はどこまでできたら十分ですか？'
        : 'この前の続き、今日はどこまでできたらうれしい？ 小さく決めておこう。';
  } else {
    const latest = Math.max(today[0]?.at ?? 0, ...commits.map((c) => c.at));
    if (!latest || now - latest < 45 * minute) return;
    const wins = today.filter((d) => d.stage === 'done').length;
    if (today[0]?.stage === 'stuck')
      text = polite
        ? '今日もお疲れさまでした。試したことだけ残して、続きは明日にしませんか。'
        : '今日はここまででも大丈夫。試したことを一つ残して、続きは明日にしようか。';
    else if (wins)
      text = polite
        ? '今日は形になったことがありましたね。ひと区切り、お疲れさまでした。'
        : '今日、ちゃんと形になったことがあったね。ここまでお疲れさま。ゆっくり休んでね。';
    else if (commits.length || today.some((d) => ['found', 'tried'].includes(d.stage)))
      text = polite
        ? '今日の作業、お疲れさまでした。次に試したいことを一つだけ残しませんか？'
        : '今日もお疲れさま。次に試したいことを一つだけ残して、気持ちよく切り上げよう。';
  }
  if (!text) return;
  const level = n.energy(p);
  const listen = n.relationship(p).style === 'listen';
  if (start && diary[0]?.stage === 'stuck' && listen)
    text = polite
      ? 'この前の続き、話したくなったら聞かせてくださいね。'
      : 'この前の続き、話したくなったら聞くよ。急がなくて大丈夫。';
  if (end && today[0]?.stage === 'done' && level === 'bright')
    text = polite
      ? 'やりましたね！ 今日の成果を日誌で一緒に振り返りませんか。'
      : 'やったね！ 今日も一歩進んだね。日誌に残ったこと、あとで一緒に振り返ろう。';
  if (level === 'quiet' || profile.style === 'brief')
    text = start
      ? polite
        ? '前の続き、今日もご一緒します。'
        : '前の続き、今日も一緒にやろうね。'
      : polite
        ? '今日もお疲れさまでした。'
        : '今日もお疲れさま。';

  const expires =
    now + Math.min(30, (start ? r.morning.minutes + 60 : r.evening.minutes + 90) - r.now) * minute;
  options.push({
    kind: 'routine',
    action: 'speak',
    score: 0,
    commit: () =>
      n.run(
        "INSERT INTO events(project,origin,body,due,sent,day,status,expires) VALUES(?,?,?,?,?,?,'unread',?)",
        p,
        origin,
        text,
        now,
        now,
        day,
        expires,
      ),
  });
}

// Local only. The public-facing draft uses counts and fixed categories, never raw diary or Git text.
export function dailyWork(n: Navi, p: string) {
  if (!n.learning(p)) return;
  const now = n.now(),
    zone = n.profile().zone,
    day = localTime(now, zone).day;
  const rows = n.rows('SELECT stage,count(*) n FROM diary WHERE project=? AND day=? GROUP BY stage', p, day);
  const count = (stage: string): number => rows.find((r) => r.stage === stage)?.n ?? 0;
  const git = n.gitContext;
  const commits =
    git?.project === p && now - git.checked < 20 * minute
      ? git.items.filter((i) => i.at <= now && localTime(i.at, zone).day === day).length
      : 0;
  const done = count('done'),
    tried = count('tried'),
    found = count('found');
  if (!done && !tried && !found && !commits) return;
  const draft = [
    '今日の個人開発。',
    done ? 'ひと区切りついた作業が' + done + '件。' : '',
    tried ? tried + '回の試行を記録しました。' : '',
    found ? '次につながる発見が' + found + '件ありました。' : '',
    commits ? '確認できたコミットは' + commits + '件。' : '',
    '#個人開発',
  ]
    .filter(Boolean)
    .join('\n');
  return { done, tried, found, commits, draft };
}
