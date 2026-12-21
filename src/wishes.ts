import { covered, noteSource } from './proposal-source.ts';
import { evolve, priorities, reflectValues, type Priority } from './values.ts';
import { goals } from './partner.ts';
import { createHash } from 'node:crypto';
import type { Navi } from './core.ts';
import type { Option } from './attention.ts';
import { check, number, normalize } from './domain.ts';
import { boundaries } from './deliberation.ts';
import { wishRoots } from './continuity.ts';
import { tags } from './ideas.ts';
import { notificationStats } from './policy.ts';

const day = 86400000;
const labels = {
  wish: '温めている',
  together: '一緒に進める',
  pause: '保留',
  retire: '見送り',
  done: '実現した',
};
type State = keyof typeof labels;
const moves: Record<State, State[]> = {
  wish: ['together', 'pause', 'retire'],
  together: ['done', 'pause', 'retire'],
  pause: ['wish', 'together', 'retire'],
  retire: ['wish'],
  done: ['wish'],
};
type Root = ReturnType<typeof wishRoots>[number];
// One relevant precedent may change the experiment, never the goal or
// the date of the opportunity. No transcript is sent to the team.
function connection(x: Root, others: Root[]) {
  const has = (re: RegExp) => others.find((y) => y.id !== x.id && y.stage === 'done' && re.test(y.title));
  const links = [
    [
      /歩数|散歩/,
      /保存|同期|日誌|再開/,
      '架空の散歩を端末Aで終えて、端末Bで相棒の変化を確かめる',
      '同じ散歩を再同期しても成長は一度だけで、両方の端末で同じ姿になる',
    ],
    [
      /道案内|グラス|地図/,
      /音声|読み上げ/,
      '架空の交差点で、視覚案内を見逃したときだけ短い音声に切り替える',
      '曲がり角を確認済みなら読み上げず、未確認なら一度だけ案内する',
    ],
    [
      /ラズパイ|省電力/,
      /保存|同期|再開/,
      '模擬した重い作業だけをPCへ引き渡し、終了後に小型端末で再開する',
      '軽作業では起動要求が出ず、重い処理の結果は一度だけ反映される',
    ],
  ] as const;
  for (const [from, to, trial, success] of links) {
    if (!from.test(x.title)) continue;
    const prior = has(to);
    if (prior) return { prior, trial, success };
  }
}
function plan(x: Root, link: ReturnType<typeof connection>) {
  const subject = '「' + x.title + '」';
  const themes = tags(x.title);
  const has = (...words: string[]) => words.some((k) => themes.includes(k));
  // Only these design choices are eligible for a Teams draft.
  const [goal, baseTrial, baseSuccess] =
    has('散歩') || /歩数/.test(x.title)
      ? [
          '散歩から戻ったとき、一緒に歩いた実感が少しずつ残るようにしたい',
          '架空の歩数で、帰宅時に相棒の姿が少し変わる画面を一つ作る',
          '歩数ゼロと散歩後で違いが分かり、同じ記録の再読込では二重に育たない',
        ]
      : has('案内', 'グラス')
        ? [
            '道に迷いそうな瞬間だけ、視界の端でそっと案内できるようになりたい',
            '架空の交差点で曲がる直前だけ矢印を出す試作を作る',
            '直進時は表示が消え、左右の分岐では向きを読み取れる',
          ]
        : has('音声', 'アバター')
          ? [
              '画面を見続けなくても、必要なときだけそばにいると伝えたい',
              '架空の作業完了を短い合図で知らせる。集中中は合図を抑える',
              '通常時は一度だけ伝わり、集中時は割り込まない',
            ]
          : has('小型端末', '省電力')
            ? [
                '普段は小さな端末だけで一緒に過ごせるようにしたい',
                '軽い処理と重い処理を模擬し、PCの起動が必要な場面だけ記録する',
                '軽い処理で起動要求が出ず、重い処理でだけ候補が残る',
              ]
            : has('日誌', '再開', 'デバイス連携') || /同期|保存/.test(x.title)
              ? [
                  '間が空いても、前にいた場所から一緒に再開できるようにしたい',
                  '架空の作業を保存し、再起動後に最後の一手と未完の一手を並べる',
                  '途中で終了しても位置が戻り、完了した操作が繰り返されない',
                ]
              : [
                  '次に同じところで困ったとき、最初から悩み直さずに済むようにしたい',
                  '以前のつまずきを架空の入力で再現し、復帰できる最小の手順を一つ試す',
                  '通常の入力では介入せず、失敗時は一度の操作で元の作業に戻れる',
                ];
  const trial = link?.trial ?? baseTrial,
    success = link?.success ?? baseSuccess;
  const blocked = x.stage === 'stuck';
  const step = blocked
    ? '再び止まった条件を切り分ける。前回の原因とは決めつけない。'
    : x.fresh && x.stage === 'tried'
      ? '今回の試行と比較できるように、変更前の結果を先に残す。' + trial
      : x.fresh && x.stage === 'found'
        ? '見つけた条件だけを変えて確かめる。' + trial
        : trial;
  return {
    title: subject + 'のその先',
    goal,
    step,
    success,
    blocked,
    roles: 'Museに見せ方を相談し、Dotsに最小の試作と検証を頼む案',
  };
}

function collect(n: Navi, p: string) {
  const roots = wishRoots(n, p);
  if (!roots.length) return [];
  const stopped = goals(n, p)
    .filter((g) => g.state !== 'active')
    .map((g) => normalize(g.name + ' ' + g.value));
  const entries = roots
    .filter((x) => !stopped.some((g) => g.includes(normalize(x.topic))))
    .map((x) => ({
      x,
      row: n.row(
        'SELECT w.*,f.kind focus,e.status,e.expires FROM wishes w LEFT JOIN wishPriority f ON f.root=w.root LEFT JOIN events e ON w.event=e.id WHERE w.root=?',
        x.id,
      ),
    }));
  return entries;
}
function sources(entries: ReturnType<typeof collect>) {
  return entries.filter(({ row }) => !['pause', 'retire'].includes(row?.state)).map(({ x }) => x);
}
export function outlook(n: Navi, p: string) {
  return reflectValues(sources(collect(n, p)));
}
export function wishView(n: Navi, p: string) {
  const entries = collect(n, p);
  let tasks: ReturnType<Navi['taskList']> | undefined;
  const others = sources(entries),
    values = reflectValues(others);
  const dreams = entries.map(({ x, row }) => {
    const taskLabel = row?.task
      ? ((tasks ??= n.taskList(p)).find((t) => t.id === row.task)?.label ?? '追跡終了')
      : undefined;
    const state = (row?.state ?? 'wish') as State;
    const link = x.stage === 'stuck' || row?.task ? undefined : connection(x, others);
    const base = plan(x, link);
    const focus: Priority | undefined =
      state === 'wish' && !row?.task ? values?.kind : (row?.focus ?? undefined);
    const idea = evolve(base, focus);
    const key = createHash('sha256')
      .update(JSON.stringify([p, x.evidence, link?.prior.evidence, row?.version ?? 0, idea]))
      .digest('hex');
    const active = state === 'wish' || state === 'together';
    const ready =
      active &&
      !row?.task &&
      !idea.blocked &&
      x.fresh &&
      ['tried', 'found', 'done', 'next'].includes(x.stage) &&
      x.at > n.now() - 7 * day;
    const event =
      ready && focus !== 'listen' && row?.offered === key && row.status === 'unread' && row.expires > n.now()
        ? row.event
        : undefined;
    return {
      ...idea,
      focus,
      priority: focus && priorities[focus].value,
      id: x.id,
      key,
      source: { turn: x.evidence.at(-1)![0]!, version: x.evidence.at(-1)![1]! },
      topic: x.topic,
      why: x.why + (link ? '「' + link.prior.title + '」をやり遂げた経験も活かせそう。' : ''),
      days: x.days,
      clue: x.clue,
      at: x.at,
      state,
      taskLabel,
      label: labels[state],
      ready,
      event,
      task: row?.task as number | undefined,
      proposed: row?.proposed as number | undefined,
      actions: moves[state].map((value) => ({
        value,
        label: value === 'wish' ? 'もう一度温める' : labels[value],
      })),
    };
  });
  return { dreams, values };
}
export function wishes(n: Navi, p: string) {
  return wishView(n, p).dreams;
}
type Wish = ReturnType<typeof wishes>[number];
function selected(n: Navi, p: string, a: any) {
  const w = wishes(n, p).find((x) => x.id === number(a.id));
  check(w && w.key === a.key, '目標や根拠が変わりました。もう一度確認してください。');
  return w;
}
export function setWish(n: Navi, p: string, a: any) {
  const w = selected(n, p, a);
  check(
    w.actions.some((x) => x.value === a.state),
    '選択できない状態です。',
  );
  n.run(
    "UPDATE events SET status='read' WHERE id=(SELECT event FROM wishes WHERE root=?) AND status='unread'",
    w.id,
  );
  n.run(
    `INSERT INTO wishes(root,state,version) VALUES(?,?,1) ON CONFLICT(root) DO UPDATE SET
    state=excluded.state,version=version+1`,
    w.id,
    a.state,
  );
  if (a.state === 'together' && w.focus && !w.task)
    n.run('INSERT OR REPLACE INTO wishPriority VALUES(?,?)', w.id, w.focus);
  if (a.state === 'wish' && !w.task) n.run('DELETE FROM wishPriority WHERE root=?', w.id);
  n.run('UPDATE settings SET revision=revision+1');
  return '目標を更新しました。外部への送信はありません。';
}
export function wishDraft(n: Navi, p: string, a: any) {
  const w = selected(n, p, a);
  check(w.state === 'together' && !w.blocked && !w.task, '一緒に進める目標を選んでください。');
  return [
    '試作相談　相棒との体験を小さく試す',
    '目的　' + w.goal,
    '最初の一歩　' + w.step,
    '確認条件　' + w.success,
    '役割案　' + w.roles,
    '対象外　本番への反映・外部公開・実データの利用',
  ].join('\n');
}
export function assignWish(n: Navi, p: string, a: any, task: number) {
  wishDraft(n, p, a);
  n.run('UPDATE wishes SET task=?,version=version+1 WHERE root=?', task, a.id);
}
export function wishReply(n: Navi, p: string, text: string) {
  const me = n.effective(p),
    polite = me.tone === 'polite';
  if (/^(?:長期目標|夢)は[?？]?$/.test(text)) return;
  const addressed = text.startsWith(me.name) || /^(君|あなた|ナビ|Navi)/.test(text);
  const q = (
    text.startsWith(me.name) ? text.slice(me.name.length) : text.replace(/^(君|あなた|ナビ|Navi)/, '')
  ).replace(/^(?:は|自身は|の)?[、 ]*/, '');
  if (
    /^(?:今|最近)?(?:一番|いちばん)?(?:何を大切にしてる|何を大事にしてる|何を大切にしていますか|大切にしていることは|大切にしてることは|価値観は|価値観は変わった|価値観って変わった|大事にしてることは|大切にしたいことは)[。！？?!]*$/.test(
      q,
    )
  ) {
    const v = outlook(n, p);
    if (!v) return polite ? 'まだ一つに絞れません。' : 'もう少し一緒に過ごしながら考えたいな。';
    const before = v.previous
      ? '前は「' + v.previous + '」を一番に考えて' + (polite ? 'いました。' : 'た。')
      : '';
    const now =
      (v.previous ? '今は「' : me.first + 'は今、「') +
      v.value +
      '」を大切にしたい' +
      (polite ? 'です。' : 'な。');
    return me.style === 'brief'
      ? now
      : before + now + (polite ? v.reason.replace(/から。$/, 'からです。') : v.reason);
  }
  if (!addressed && /^(?:今|これから)?(?:目標|長期目標)/.test(q)) return;
  if (
    !/^(?:いつか|将来|これから|今|いつか一緒に|一緒に)?[、 ]?(?:やりたいこと|叶えたいこと|叶えたい夢|夢|目標|長期目標)(?:は|ある|ってある|はある|は何|はなに|って何|はありますか|を教えて)[。！!？?]*$/.test(
      q,
    )
  )
    return;
  const w = wishes(n, p)
    .filter((x) => ['wish', 'together'].includes(x.state))
    .sort(
      (a, b) =>
        Number(b.ready) - Number(a.ready) ||
        Number(b.state === 'together') - Number(a.state === 'together') ||
        b.at - a.at,
    )[0];
  if (!w) return polite ? 'まだ具体的に語れる夢はありません。' : 'まだこれだと言える夢はないかな。';
  const goal = me.first + 'はいつか、' + w.goal + (polite ? 'です。' : 'な。');
  return me.style === 'brief'
    ? goal
    : goal +
        w.why +
        (polite ? 'あの経験がきっかけです。' : 'あれがきっかけなんだ。') +
        (w.blocked
          ? '今は先に、' + w.step
          : w.task
            ? '依頼の状況は「' + w.taskLabel + '」。'
            : w.ready
              ? '今なら、' + w.step + '。' + (polite ? '一緒に試しませんか？' : '一緒に試してみない？')
              : '');
}

export function wishNotice(n: Navi, p: string, id: number) {
  if (!n.row('SELECT 1 FROM wishes WHERE event=?', id)) return;
  const b = boundaries(n, p);
  if (b.dayStop || b.stance.reason) return;
  return wishes(n, p).find((w) => w.event === id);
}

// Unread items with withdrawn sources must not block ordinary proposals.
export function withdrawStale(n: Navi, now: number) {
  for (const e of n.rows(
    "SELECT e.id,e.project,e.expires FROM wishes w JOIN events e ON w.event=e.id WHERE e.status='unread'",
  )) {
    if (e.expires <= now || !wishes(n, e.project).some((w) => w.event === e.id))
      n.run("UPDATE events SET status='cancelled' WHERE id=?", e.id);
  }
}
export function considerWishes(n: Navi, options: Option[], now: number, dayKey: string, hold: string) {
  if (
    hold ||
    n.row(
      "SELECT 1 FROM noticeUsage WHERE channel='local' AND spark=1 AND day=? AND sent>=?",
      dayKey,
      now - 2 * day,
    )
  )
    return;
  const last = notificationStats(n, dayKey).last;
  for (const { project: p } of n.rows(
    `SELECT DISTINCT project FROM diary WHERE at>? AND at<=? AND stage IN ('tried','found','done','next')`,
    now - 7 * day,
    now,
  )) {
    const b = boundaries(n, p);
    if (b.dayStop || b.stance.reason || (last != null && now - last < n.effective(p).cooldown * 60000))
      continue;
    if (
      n.row(
        `SELECT 1 FROM events WHERE project=? AND origin='spark' AND (day=? OR (status IN ('prepared','unread') AND expires>?))`,
        p,
        dayKey,
        now,
      )
    )
      continue;
    const candidates = wishes(n, p).filter((w) => w.ready && w.proposed == null);
    if (!candidates.length) continue;
    // A personal turn and a later push must not repeat the same goal.
    // Check again next day; do not consume the offer or delay reservations.
    const mentioned = new Set(
      n
        .rows(
          'SELECT root FROM echoes WHERE project=? AND root IS NOT NULL AND (day=? OR at>?)',
          p,
          dayKey,
          now - 6 * 3600000,
        )
        .map((e) => e.root),
    );
    const recent = n
      .rows(
        "SELECT s.topic FROM sparks s JOIN ideas i ON s.seed=i.id WHERE i.project=? AND s.state IN ('open','saved','later','pass') AND s.at>?",
        p,
        now - 30 * day,
      )
      .map((x) => normalize(x.topic))
      .filter(Boolean);
    for (const w of candidates) {
      // A preference for listening may narrow contact, never grant permission.
      if (w.focus === 'listen' || mentioned.has(w.id) || covered(n, w.source, dayKey, now)) continue;
      if (recent.some((t) => t.includes(normalize(w.topic)) || normalize(w.topic).includes(t))) continue;
      options.push({
        kind: 'idea',
        action: 'speak',
        score: w.state === 'together' ? 10 : 8,
        commit: () => {
          noteSource(n, w.source);
          const id = Number(
            n.run(
              `INSERT INTO events(project,origin,body,due,sent,day,status,expires,reason)
          VALUES(?,'spark','いつか一緒に試したいことがあります。',?,?,?,'unread',?,'目標に新しい手がかり')`,
              p,
              now,
              now,
              dayKey,
              Math.min(w.at + 7 * day, now + 3 * day),
            ).lastInsertRowid,
          );
          n.run(
            `INSERT INTO wishes(root,event,offered,proposed) VALUES(?,?,?,?)
          ON CONFLICT(root) DO UPDATE SET event=excluded.event,offered=excluded.offered,proposed=excluded.proposed`,
            w.id,
            id,
            w.key,
            now,
          );
        },
      });
    }
  }
}
