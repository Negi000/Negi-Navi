import { createHash } from 'node:crypto';
// A read model over primary evidence. No timers, second transcript, or independent votes.
import type { Signal } from './values.ts';
import type { Navi } from './core.ts';
import { normalize, localTime, type Profile } from './domain.ts';
import { allowed, brief } from './sparks.ts';
import { reviews } from './opinions.ts';
import { interests } from './interests.ts';
import { topicName } from './companion.ts';
import { boundaries } from './deliberation.ts';

const day = 86400000;
type Entry = ReturnType<Navi['diary']>[number];
type Progress = { turn?: number; version?: number } & Pick<
  Entry,
  'stage' | 'body' | 'topic' | 'day' | 'at'
> & { closed?: number; muted?: number };
type Story = {
  title: string;
  at: number;
  days: number;
  then: string;
  now: string;
  why: string;
  open: boolean;
  changed: boolean;
  keepsake: boolean;
  memory?: string;
  source: '日誌' | '試行';
};
const usable = (s: string) => allowed(s) && !/[「」『』]|他の人|同僚|友達|知人|サンプル/.test(s);
const subject = (s: string) =>
  s.length >= 2 && !/^(作業|処理|てすと|機能|開発|確認|問題|原因|今日|さっき|自分|あれ|これ|それ)$/.test(s);
const thought = {
  stuck: 'どんな条件でつまずくのか、そこが気になってる。',
  tried: '試す前と後で何が変わったのか、もう少し見てみたい。',
  next: '最初の一歩をどこまで小さくできるかが気になってる。',
  found: '手がかりが見えたね。同じ条件でもう一度起きるかを確かめたい。',
  done: 'ここはいったん区切りがついたね。',
  moment: 'この日のことは覚えておきたいな。',
};

function read(n: Navi, p: string, topic?: string): Progress[] {
  return n
    .rows(
      `SELECT d.turn,d.version,d.stage,d.body,d.topic,d.day,d.at,w.closed,m.id muted FROM diary d INDEXED BY ${topic ? 'diary_subject' : 'diary_recent'}
    LEFT JOIN interests w ON w.entry=d.turn LEFT JOIN mutedQuestions m ON m.id=w.id
    WHERE d.project=? AND d.topic!='' AND d.at<=? ${topic ? 'AND d.topic=?' : ''}
    ORDER BY d.turn DESC LIMIT ${topic ? 128 : 512}`,
      p,
      n.now(),
      ...(topic ? [topic] : []),
    )
    .reverse() as Progress[];
}

function experience(items: Progress[]) {
  const distinct = new Map<string, Progress>();
  for (const x of items) {
    if (x.stage === 'next') continue;
    const key = x.stage + ' ' + normalize(x.body);
    if (!distinct.has(key)) distinct.set(key, x);
  }
  const days = new Set([...distinct.values()].map((x) => x.day)).size;
  const stages = new Set([...distinct.values()].map((x) => x.stage));

  // A finished arc must have a beginning, a distinct day of effort and an outcome.
  const first = items.find((x) => x.stage === 'stuck');
  const middle =
    first &&
    items.find((x) => x.day !== first.day && x.at > first.at && ['tried', 'found'].includes(x.stage));
  const keepsake =
    days >= 3 &&
    !!(
      (middle && items.some((x) => x.at > middle.at && x.day !== middle.day && x.stage === 'done')) ||
      (stages.has('moment') && stages.has('done') && stages.size >= 3)
    );
  const success = items.find((x) => x.stage === 'done' && middle && x.at > middle.at && x.day !== middle.day);
  const moment = items.find((x) => x.stage === 'moment');
  const memory =
    keepsake && success && first
      ? '「' + brief(first.body) + '」から「' + brief(success.body) + '」まで。'
      : keepsake && moment
        ? '「' + brief(moment.body) + '」という言葉が残ってる。'
        : undefined;
  return { days, stages, keepsake, memory };
}

// Count a return only when the evidence changes, at most once per local date.
// A repeated report still establishes the latest state, but cannot deepen a bond.
function trace(raw: Progress[]): Story | undefined {
  const last = raw.at(-1);
  if (!last || !subject(last.topic) || !usable(last.body)) return;
  const items = raw.slice(raw.findLastIndex((x) => !!x.muted) + 1).filter((x) => usable(x.body));
  const latest = items.findLast((x) => x.stage !== 'moment');
  if (!latest) return;
  const solved = items.findLastIndex((x) => x.stage === 'done');
  if (items.slice(solved + 1).some((x) => x.closed)) return;
  const { days, stages, keepsake, memory } = experience(items);
  if (days < 2 || stages.size < 2) return;
  const prior = items.findLast(
    (x) => x.day !== latest.day && x.stage !== latest.stage && x.stage !== 'moment' && x.at <= latest.at,
  );
  const start = items[0];
  const end = latest === start ? last : latest;
  const reopened = solved >= 0 && latest.stage === 'stuck';
  const realized = latest.stage === 'done' && items.some((x) => x.stage === 'stuck' && x.day !== latest.day);
  const now = reopened
    ? '一度は進んだけど、また止まったね。前と同じ原因かは、まだ分からない。'
    : realized
      ? '最初につまずいたところから、ここまで来たね。'
      : thought[latest.stage];
  return {
    title: topicName(start.body) || brief(start.body),
    at: latest.at,
    days,
    source: '日誌',
    then: prior ? thought[prior.stage] : '',
    now,
    why: '「' + brief((prior ?? start).body) + '」から「' + brief(end.body) + '」へ。',
    open: latest.stage !== 'done',
    changed: !!prior,
    keepsake,
    memory,
  };
}

function experiments(n: Navi, p: string): Story[] {
  const ids = n.rows(
    `SELECT s.event FROM sparks s JOIN ideas i ON i.id=s.seed
    WHERE i.project=? AND s.state='saved' AND i.speaker='本人'
    AND NOT EXISTS(SELECT 1 FROM interests w WHERE w.idea=i.id AND w.closed=1)
    AND EXISTS(SELECT 1 FROM trials t WHERE t.seed=s.seed AND t.at>?)
    ORDER BY (SELECT max(at) FROM trials WHERE seed=s.seed) DESC LIMIT 6`,
    p,
    n.now() - 180 * day,
  );
  if (!ids.length) return [];
  const zone = n.profile().zone;
  return reviews(
    n,
    p,
    ids.map((x) => x.event),
  ).flatMap((r): Story[] => {
    const facts = r.history.filter((f) => !f.expired && f.at <= n.now());
    if (!usable(r.body) || facts.some((f) => !usable(f.detail))) return [];
    const date = (at: number) => localTime(at, zone).day;
    const last = facts.at(-1);
    if (!last) return [];
    const days = new Set(facts.map((f) => date(f.at))).size;
    const prior = facts.findLast((f) => date(f.at) !== date(last.at) && f.then !== r.current.label);
    if (days < 2 || !prior) return [];
    return [
      {
        title: brief(r.body),
        source: '試行',
        days,
        at: last.at,
        then: prior.then,
        now: r.current.label,
        why: r.current.why + '「' + brief(prior.detail) + '」と「' + brief(last.detail) + '」。',
        open: r.current.key === 'mixed' || r.current.key === 'blocked',
        changed: true,
        keepsake: false,
      },
    ];
  });
}

export function continuity(n: Navi, p: string) {
  if (!n.learning(p)) return [];
  const groups = new Map<string, Progress[]>();
  for (const row of read(n, p)) {
    if (!groups.has(row.topic)) groups.set(row.topic, []);
    groups.get(row.topic)!.push(row);
  }
  const stories = [...groups.values()].map(trace).filter((x): x is Story => !!x);
  return [...stories, ...experiments(n, p)].sort((a, b) => b.at - a.at);
}

export function innerQuestion(user: string, me: Profile) {
  const q = (user.startsWith(me.name) ? 'ナビ' + user.slice(me.name.length) : user)
    .replace(/^(?:ナビ|君|あなた)(?:は|の)?[、 ]*/, '')
    .replace(/[？?。！!]+$/, '');
  const named = q.match(
    /^(.{2,36}?)(?:のこと|について|の件)(?:は|、)?(?:今は?|最近)?どう(?:思う|考えてる|思ってる|思いますか)$/,
  );
  if (
    named &&
    usable(named[1]) &&
    !/^(この|あの|前の|この前の)(案|提案|プロジェクト|開発|案件)$/.test(named[1])
  )
    return { topic: normalize(named[1]) };
  if (
    /^(?:今|最近|いま|今も)?[、 ]?(?:何が気になって(?:る|いる|ますか|いますか)|気になって(?:る|いる)こと(?:は|、?ある|ってある|あるの|はありますか)|何を考えて(?:る|いる|ますか|いますか))$/.test(
      q,
    )
  )
    return 'open';
  if (
    /^(?:最近|何か|前と比べて|前から)?[、 ]?(?:考え|見方|意見)(?:が|は|の)?変わった(?:こと(?:は|ある|ってある|はありますか)|ところは|の|こと)?$/.test(
      q,
    )
  )
    return 'change';
  if (
    /^(?:特に|一番|この案件で|このプロジェクトで)?(?:思い入れのある|思い入れがある|印象に残ってる|印象に残っている)(?:こと|もの|機能|思い出)(?:は|ある|ってある|はありますか)$/.test(
      q,
    )
  )
    return 'bond';
}

export function innerReply(n: Navi, p: string, user: string) {
  const me = n.effective(p),
    kind = innerQuestion(user, me);
  if (!kind) return;
  const polite = me.tone === 'polite';
  if (!n.learning(p) && typeof kind === 'object') return;
  if (!n.learning(p))
    return polite ? '今はこの案件の記憶を休ませています。' : '今はこの案件の記憶を休ませてるよ。';
  if (typeof kind === 'object') {
    const story = trace(read(n, p, kind.topic));
    if (!story) return;
    return tell(story, 'open', me);
  }
  const items = continuity(n, p);
  const story = items.find((x) =>
    kind === 'bond' ? x.keepsake : kind === 'change' ? x.changed : x.open && n.now() - x.at <= 30 * day,
  );
  if (story) return tell(story, kind, me);
  if (kind === 'open') {
    const pending = interests(n, p).find((x) => !x.closed && x.at <= n.now() && n.now() - x.at <= 30 * day);
    if (pending)
      return (polite ? 'この問いが気になっています。' : '今はこれが気になってる。') + pending.question;
  }
  const empty =
    kind === 'bond'
      ? '思い入れを語れるほどの積み重ねは、まだ'
      : kind === 'change'
        ? '考えが変わったと言える材料は、まだ'
        : '今、特に気にかかっていることは';
  return empty + (polite ? 'ありません。' : 'ないよ。');
}

function tell(story: Story, kind: 'bond' | 'change' | 'open', me: Profile) {
  const polite = me.tone === 'polite',
    title = '「' + story.title + '」';
  const short = me.style === 'brief';
  if (kind === 'bond')
    return (
      title +
      'のこと' +
      (polite ? 'です。' : 'かな。') +
      (short
        ? ''
        : (story.memory ?? story.why) +
          '一緒に何度も向き合ったから、' +
          me.first +
          'にとっても特別' +
          (polite ? 'です。' : 'だよ。'))
    );
  const intro = title + 'のこと' + (polite ? 'ですね。' : 'だね。');
  if (story.source === '試行') {
    const before =
      kind === 'change' && !short
        ? '前は「' + story.then + '」' + (polite ? 'と考えていました。' : 'と考えてた。')
        : '';
    return (
      intro +
      before +
      '今は「' +
      story.now +
      '」' +
      (polite ? 'と考えています。' : 'だと思う。') +
      (short ? '' : story.why)
    );
  }
  if (short) return intro + story.now;
  const thought = polite ? '「' + story.now.replace(/。$/, '') + '」というのが今の考えです。' : story.now;
  return intro + story.why + thought;
}

// A milestone may replace the usual celebration. Never a second message or API request.
export function milestone(n: Navi, p: string, e: Pick<Entry, 'topic' | 'body' | 'stage'>, profile: Profile) {
  if (
    e.stage !== 'done' ||
    !subject(e.topic) ||
    profile.style === 'brief' ||
    !n.learning(p) ||
    n.listening(p)
  )
    return;
  const rows = read(n, p, e.topic);
  if (rows.length < 2 || rows.some((x) => x.stage === 'done' || x.closed)) return;
  const story = trace([...rows, { ...e, day: n.day(), at: n.now() }]);
  if (!story?.keepsake) return;
  const state = boundaries(n, p);
  if (state.stop || state.silent || state.stance.reason || state.stance.mode === 'rest') return;
  const start = rows.find((x) => x.stage === 'stuck' && usable(x.body));
  if (!start) return;
  const polite = profile.tone === 'polite';
  const cheer = n.energy(p) === 'quiet' ? '' : polite ? 'やりましたね！　' : 'やったね！　';
  return (
    cheer +
    '「' +
    brief(start.body) +
    '」' +
    (polite ? 'と話していた頃を思い出します。' : 'って話してた頃を思い出すよ。') +
    (polite
      ? '何度も一緒に追いかけてきたので、私もうれしいです。'
      : '何度も一緒に追いかけてきたから、私もうれしいな。'
    ).replace('私', profile.first)
  );
}

// Reuse a greeting already authorized by the shared attention and recall rules.
export function greetingThought(n: Navi, p: string, e: Entry, me: Profile) {
  if (e.stage !== 'found' || me.style === 'brief' || !subject(e.topic)) return '';
  const rows = read(n, p, e.topic);
  const story = trace(rows);
  if (!story?.open || !story.changed || story.at !== e.at) return '';
  if (!rows.some((r) => r.stage === 'stuck' && r.day !== e.day && usable(r.body))) return '';
  return (
    me.first +
    (me.tone === 'polite'
      ? 'は、あの手がかりで再現条件を絞れるかが気になっています。'
      : 'は、あの手がかりで再現条件を絞れるかが気になってる。')
  );
}

// Reuse the exact same test as the memory panel. Pin decisions to the first
// completed arc and keep the source in the diary, including after a restart.
export function wishRoots(n: Navi, p: string) {
  if (!n.learning(p)) {
    cache.delete(n);
    return [];
  }
  const topics = n.rows(
    `SELECT d.topic, max(d.turn) last, max(w.root) pinned
    FROM diary d LEFT JOIN wishes w ON w.root=d.turn
    WHERE d.project=? AND d.topic!='' AND d.at<=?
    GROUP BY d.topic HAVING count(DISTINCT d.day)>=3 AND max(d.stage='done')=1
    ORDER BY pinned IS NOT NULL DESC,last DESC LIMIT 32`,
    p,
    n.now(),
  );
  const support = new Map(
    n
      .rows('SELECT turn,style FROM support WHERE project=? AND at<=? ORDER BY at DESC LIMIT 128', p, n.now())
      .map((r) => [r.turn, r.style]),
  );
  // Hash the actual input, including edits, muted interests and support.
  // Reuse only the previous bounded window. Never cache a decision to speak.
  const previous = cache.get(n);
  const next = new Map<string, ReturnType<typeof rootForTopic>>();
  const feedback = JSON.stringify([...support]);
  const roots = topics.flatMap(({ topic, pinned }) => {
    const rows = read(n, p, topic);
    const key = createHash('sha256')
      .update(feedback)
      .update(JSON.stringify([p, topic, pinned, rows]))
      .digest('hex');
    const result = previous?.get(key) ?? rootForTopic(topic, pinned, rows, support);
    next.set(key, result);
    return result;
  });
  cache.set(n, next);
  return roots;
}
const cache = new WeakMap<Navi, Map<string, ReturnType<typeof rootForTopic>>>();
function rootForTopic(topic: string, pinned: number | null, rows: Progress[], support: Map<number, string>) {
  const story = trace(rows);
  if (!story?.keepsake || !usable(story.title) || !story.memory) return [];
  const items = rows.slice(rows.findLastIndex((x) => !!x.muted) + 1).filter((x) => usable(x.body));
  // Find the first day the memory qualified. A later success must not
  // resurrect a declined goal or become its own opportunity to speak.
  let lo = 2,
    hi = items.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (experience(items.slice(0, mid + 1)).keepsake) hi = mid;
    else lo = mid + 1;
  }
  const root = items[lo];
  const id = pinned ?? root.turn;
  if (!id) return [];
  const latest = items.at(-1)!;
  const signals: Signal[] = [];
  // Explicit feedback takes precedence over interpreting that episode.
  // The rest of the signals require an established shared memory.
  const seen = new Set<string>(),
    reports = new Set<string>();
  let completed: string | undefined;
  for (let i = 0; i < items.length; i++) {
    const item = items[i],
      prior = items[i - 1];
    const body = normalize(item.body);
    const style = support.get(item.turn!);
    const kind: Signal['kind'] | undefined =
      style === 'listen' || style === 'plan' || style === 'cheer'
        ? style
        : i < lo || reports.has(body)
          ? undefined
          : item.stage === 'moment' && /(嬉しかった|うれしかった|楽しかった)/.test(item.body)
            ? 'joy'
            : item.stage === 'stuck' && completed && completed !== item.day
              ? 'recover'
              : item.at - prior.at >= 7 * day && ['tried', 'found', 'done'].includes(item.stage)
                ? 'return'
                : undefined;
    if (item.stage === 'done') completed = item.day;
    reports.add(body);
    if (!kind || seen.has(kind)) continue;
    seen.add(kind);
    signals.push({ kind, day: item.day, at: item.at, id: item.turn!, version: item.version! });
  }
  const fresh =
    latest.stage !== 'moment' &&
    latest.day !== root.day &&
    latest.at > root.at &&
    !items.slice(0, -1).some((x) => normalize(x.body) === normalize(latest.body));
  return [
    {
      id,
      signals,
      topic,
      title: story.title,
      why: story.memory,
      days: story.days,
      at: latest.at,
      stage: items.findLast((x) => x.stage !== 'moment')!.stage,
      fresh,
      clue: fresh ? brief(latest.body) : '',
      evidence: items.map((x) => [x.turn, x.version]),
    },
  ];
}
