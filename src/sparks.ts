import { covered, noteSource } from './proposal-source.ts';
import type { Option } from './attention.ts';
import { measurements } from './inquiry.ts';
import { finding } from './research.ts';
import { rememberProposal } from './opinions.ts';
import { links, attach, reports, question } from './interests.ts';
import { idle } from './policy.ts';
import { initiative } from './daytime.ts';
import { experience, stance } from './partner.ts';
import type { Navi } from './core.ts';
import { check, number, states, type State } from './domain.ts';
import { experiment, relation, ideaFromChat, safeExcerpt, tags } from './ideas.ts';
import { stages } from './companion.ts';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const dayMs = 86400000;
export type Context = {
  key?: string;
  kind: 'report' | 'memory' | 'idea' | 'journal' | 'task' | 'git';
  id: string | number;
  label: string;
  body: string;
  at: number;
  version: number;
};
export type Ref = Pick<Context, 'kind' | 'id' | 'version'>;
export const allowed = (s: string) =>
  s.length <= 500 &&
  safeExcerpt(s) &&
  !/中止|撤回|見送|やめた|不要|したくない|作らない|作りたくない|苦手|嫌い|しないで|却下|非公開|病歴|診断|氏名|住所|友人|他人|例文|引用/.test(
    s,
  );
export const brief = (s: string) => (s.length > 60 ? s.slice(0, 59) + '…' : s);
export const ref = (c: Context): Ref => ({ kind: c.kind, id: c.id, version: c.version });
export const same = (a: Ref, b: Ref) => a.kind === b.kind && a.id === b.id && a.version === b.version;

// Explicitly bind one local checkout to one project. No diff, author, network or persistent subject cache.
export async function refreshGit(n: Navi, path: string, project: string) {
  n.gitContext = undefined;
  if (!path || !project || !n.learning(project)) return;
  const { stdout } = await promisify(execFile)(
    'git',
    [
      '-C',
      path,
      '--no-pager',
      'log',
      '--no-show-signature',
      '--no-merges',
      '-12',
      '--format=%H%x00%ct%x00%s',
    ],
    { timeout: 8000, maxBuffer: 131072 },
  );
  if (!n.learning(project)) return;
  const items: Context[] = [];
  for (const line of stdout.trim().split('\n')) {
    const [id, t, body] = line.split('\0');
    if (!body || !allowed(body) || !/^[a-f0-9]{40,64}$/.test(id)) continue;
    items.push({ kind: 'git', id, label: 'Git ' + id.slice(0, 7), body, at: Number(t) * 1000, version: 1 });
  }
  n.gitContext = { project, items, checked: n.now() };
}
export type GitContext = { project: string; items: Context[]; checked: number };

export function context(n: Navi, p: string, now: number) {
  const recent = now - 7 * dayMs;
  const items: Context[] = [
    ...n
      .rows(
        'SELECT id,body,observed,state FROM tasks WHERE project=? AND closed=0 AND expires>? AND state IN (?,?,?) ORDER BY observed DESC LIMIT 12',
        p,
        now,
        'working',
        'verifying',
        'saving',
      )
      .map((t) => ({
        kind: 'task' as const,
        id: t.id,
        body: t.body,
        label: '依頼 #' + t.id + '・' + states[t.state as State],
        at: t.observed,
        version: t.observed,
      })),
    ...n
      .rows(
        "SELECT turn,stage,at,body,version,topic FROM diary WHERE project=? AND at>=? AND stage!='moment' ORDER BY turn DESC LIMIT 30",
        p,
        recent,
      )
      .map((d) => ({
        kind: 'journal' as const,
        id: d.turn,
        key: d.topic,
        body: d.body,
        label: '日誌・' + stages[d.stage as keyof typeof stages],
        at: d.at,
        version: d.version,
      })),
    ...n
      .rows(
        "SELECT id,at,name,value,version FROM memories WHERE project=? AND NOT EXISTS(SELECT 1 FROM commitments g WHERE g.memory=memories.id AND g.version=memories.version AND g.state!='active') ORDER BY at DESC LIMIT 100",
        p,
      )
      .filter((m) => allowed(m.name))
      .map((m) => ({
        kind: 'memory' as const,
        id: m.id,
        body: m.value,
        label: '記憶',
        at: m.at,
        version: m.version,
      })),
    ...n
      .rows(
        "SELECT id,body,source,at FROM ideas WHERE project=? AND speaker='本人' AND source!='日誌の問い' AND NOT EXISTS(SELECT 1 FROM interests w WHERE w.idea=ideas.id AND w.closed=1) ORDER BY id DESC LIMIT 150",
        p,
      )
      .map((i) => ({
        kind: 'idea' as const,
        id: i.id,
        body: i.body,
        label: i.source + 'の案',
        at: i.at,
        version: 1,
      })),
  ];
  const git = n.gitContext;
  if (git?.project === p && now - git.checked < 20 * 60000)
    items.push(...git.items.filter((c) => c.at >= recent && c.at <= now));
  return items.filter((c) => allowed(c.body));
}
export function match(seed: string, c: Context) {
  const { why } = relation(seed, c.body);
  const meaningful = why.filter(
    (w) =>
      !['ゲーム', '習慣', 'アイデア整理', 'デバイス連携'].includes(w) &&
      !/^(?:たい|したい|作りたい|できたら|いいな|したら|.*したい|.*できる|.*という|.*のはどう)$/.test(w) &&
      (w.includes(' × ') || /[一-龠ァ-ヶa-z0-9]/i.test(w)),
  );
  if (!meaningful.length) return;
  const score = (meaningful.some((w) => w.includes(' × ')) ? 6 : 0) + Math.min(3, meaningful.length) * 2;
  return { c, why: meaningful[0], score };
}
function best(items: Context[], seed: any) {
  const ranked = items
    .filter((c) => c.body !== seed.body && (c.kind !== 'idea' || c.at < seed.at))
    .map((c) => match(seed.body, c))
    .filter((x) => !!x)
    .sort((a, b) => b.score - a.score || b.c.at - a.c.at);
  let work = ranked.find((x) => ['task', 'journal', 'git'].includes(x.c.kind));
  const old = ranked.find((x) => ['memory', 'idea'].includes(x.c.kind) && x.c.body !== work?.c.body);
  if (!work && !old) return;
  // One extra hop through a concrete previous idea. Do not walk arbitrary chains.
  if (old && !work) {
    work = items
      .filter((c) => ['journal', 'git', 'task'].includes(c.kind) && c.body !== old.c.body)
      .map((c) => match(old.c.body, c))
      .filter((x) => !!x)
      .filter((x) => x.why !== old.why)
      .sort((a, b) => b.score - a.score || b.c.at - a.c.at)[0];
  }
  const hits = [old, work].filter((x) => !!x);
  const topic = hits[0].why;
  return {
    seed,
    refs: hits.map((h) => ref(h.c)),
    topic,
    score: hits.reduce((a, h) => a + h.score, 0) + (work ? 3 : 0) + (old && work ? 10 : 0),
  };
}

export function muted(n: Navi, p: string, topic: string, id: number, now: number) {
  return !!n.row(
    `SELECT 1 FROM sparks s JOIN ideas i ON i.id=s.seed
    WHERE i.project=? AND s.topic=? AND s.seed!=? AND s.at>CASE WHEN s.state='pass' THEN ? ELSE ? END`,
    p,
    topic,
    id,
    now - 30 * dayMs,
    now - 7 * dayMs,
  );
}
// A fresh journal entry can turn a quiet draft into one timely suggestion.
// Waiting alone, an edited source, or a draft the user has rated cannot do this.
function revisit(n: Navi, options: Option[], now: number, day: string) {
  const drafts = n.rows(
    `SELECT i.*,s.event,s.refs,s.topic,s.at preparedAt FROM sparks s
 JOIN ideas i ON i.id=s.seed JOIN events e ON e.id=s.event
 WHERE e.status='prepared' AND s.state='open' AND e.expires>?
 AND NOT EXISTS(SELECT 1 FROM paused WHERE project=i.project)
 AND NOT EXISTS(SELECT 1 FROM timing WHERE event=e.id)
 AND EXISTS(SELECT 1 FROM diary WHERE project=i.project AND at>s.at AND at<=?)
 ORDER BY s.at DESC LIMIT 12`,
    now,
    now,
  );
  for (const seed of drafts) {
    const p = seed.project;
    if (idle(n, p, 'spark', 15) || muted(n, p, seed.topic, seed.id, now)) continue;
    const items = [...context(n, p, now), ...reports(n, p)];
    const refs: Ref[] = JSON.parse(seed.refs);
    if (!refs.every((r) => items.some((c) => same(c, r)))) continue;
    const fresh = items.find(
      (c) => c.kind === 'journal' && c.at > seed.preparedAt && c.at <= now && match(seed.body, c),
    );
    if (
      !fresh ||
      items.some((c) => c.kind === 'journal' && fresh.key && c.key === fresh.key && c.at > fresh.at)
    )
      continue;
    const updated = [...refs.filter((r) => r.kind === 'memory' || r.kind === 'idea').slice(0, 1), ref(fresh)];
    const delta = experience(n, p).get(seed.topic)?.delta ?? 0;
    const decision = initiative(
      n,
      p,
      interval(n, p, now),
      updated,
      match(seed.body, fresh)!.score + 3,
      delta,
      false,
      true,
    );
    if (decision.action !== 'speak') continue;
    options.push({
      kind: 'progress',
      action: 'speak',
      score: match(seed.body, fresh)!.score + delta,
      commit: () => {
        n.run('UPDATE sparks SET refs=?,at=? WHERE event=?', JSON.stringify(updated), now, seed.event);
        n.run(
          "UPDATE events SET status='unread',sent=?,day=?,reason='準備後に関連する進展があった' WHERE id=?",
          now,
          day,
          seed.event,
        );
      },
    });
  }
}
function interval(n: Navi, p: string, now: number) {
  const last = n.row(
    "SELECT MAX(sent) t FROM noticeUsage WHERE channel='local' AND sent>=?",
    now - 2 * dayMs,
  ).t;
  return last != null && now - last < n.effective(p).cooldown * 60000 ? '通知間隔' : '';
}
export function consider(n: Navi, options: Option[], now: number, day: string, night: any[] = [], hold = '') {
  if (
    n.row(
      "SELECT 1 FROM noticeUsage WHERE channel='local' AND spark=1 AND day=? AND sent>=?",
      day,
      now - 2 * dayMs,
    )
  )
    return;
  // Restore the original question only for unnoticed, unscored indirect drafts.
  // Their three-day work window has now closed so stale evidence cannot recreate them.
  n.run(
    `DELETE FROM sparks WHERE state='open' AND event IN (
    SELECT d.event FROM indirectDrafts d JOIN events e ON e.id=d.event
    WHERE e.status='prepared' AND e.expires<=? AND NOT EXISTS(SELECT 1 FROM timing t WHERE t.event=d.event))`,
    now,
  );
  if (!hold) revisit(n, options, now, day);
  const rows = n.rows(
    `SELECT i.*,s.retry,s.refs prior FROM ideas i LEFT JOIN sparks s ON s.seed=i.id
    WHERE i.speaker='本人' AND ((i.source='Gemini' AND i.origin IS NOT NULL AND i.at>=?) OR s.state='later') AND i.at<=?
    AND NOT EXISTS(SELECT 1 FROM interests w WHERE w.idea=i.id AND w.closed=1)
    AND (s.seed IS NULL OR (s.state='later' AND s.at<=?))
    AND NOT EXISTS(SELECT 1 FROM paused WHERE project=i.project)
    ORDER BY s.retry DESC,i.at DESC,i.id DESC LIMIT 40`,
    now - 30 * dayMs,
    now - 30 * 60000,
    now,
  );
  const cache = new Map<string, Context[]>();
  const learned = new Map<string, ReturnType<typeof experience>>();
  for (const seed of [...night, ...links(n, day), ...rows]) {
    const p = seed.project;
    if (!allowed(seed.body) || (!seed.watch && !seed.night && !seed.retry && !ideaFromChat(seed.body)))
      continue;
    // A different private draft in this project must not block an explicit retry.
    const cacheKey = JSON.stringify([p, !!seed.retry]);
    if (!cache.has(cacheKey)) {
      const busy =
        idle(n, p, 'spark', 15) ||
        n.row(
          "SELECT 1 FROM events WHERE origin='spark' AND day=? AND project=? AND (?=0 OR status!='prepared')",
          day,
          p,
          Number(!!seed.retry),
        );
      const blocked = n.row(
        "SELECT 1 FROM events WHERE project=? AND origin='spark' AND (status='unread' OR (status='prepared' AND ?=0)) AND expires>?",
        p,
        Number(!!seed.retry),
        now,
      );
      cache.set(cacheKey, busy || blocked ? [] : [...context(n, p, now), ...reports(n, p)]);
    }
    const items = cache.get(cacheKey)!;
    if (!items.length) continue;
    if (seed.retry && seed.prior && (seed.source === '日誌の問い' || now - seed.at >= 30 * dayMs)) {
      const refs: Ref[] = JSON.parse(seed.prior);
      const found = refs.map((r) => items.find((c) => same(c, r))).filter((c) => !!c);
      const primary = found[0] && match(seed.body, found[0]);
      if (primary && found.length === refs.length) {
        seed.night = true;
        seed.links = refs;
        seed.subject = primary.why;
        seed.points = 40;
      } else continue;
    }
    if (seed.retry) {
      const prior = n.row(
        'SELECT interest FROM connections JOIN sparks ON connections.event=sparks.event WHERE seed=?',
        seed.id,
      );
      if (prior) {
        const previous: Ref[] = JSON.parse(seed.prior);
        if (!previous.every((r) => items.some((c) => same(c, r)))) continue;
        seed.watch = prior.interest;
        seed.links = previous;
        seed.points = 40;
        seed.subject = n.row('SELECT topic FROM sparks WHERE seed=?', seed.id).topic;
      }
    }
    const choice =
      seed.night || seed.watch
        ? { seed, refs: seed.links as Ref[], topic: seed.subject as string, score: Number(seed.points) }
        : best(items, seed);
    if (!choice || muted(n, p, choice.topic, seed.id, now)) continue;
    if (!learned.has(p)) learned.set(p, experience(n, p));
    const delta = learned.get(p)?.get(choice.topic)?.delta ?? 0;
    const decision = initiative(
      n,
      p,
      hold || interval(n, p, now) || (seed.indirect ? '記憶を介した仮説なので、まず企画にだけ残します' : ''),
      choice.refs,
      choice.score,
      delta,
      !!seed.retry,
    );
    // A private draft must not consume the one requested follow-up.
    if (decision.action === 'wait' || (seed.retry && decision.action !== 'speak')) continue;
    const journals = choice.refs
      .filter((ref) => ref.kind === 'journal')
      .map((ref) => ({ turn: Number(ref.id), version: ref.version }));
    if (
      !seed.retry &&
      decision.action === 'speak' &&
      journals.length &&
      journals.every((s) => covered(n, s, day, now))
    )
      continue;
    options.push({
      kind: seed.retry ? 'retry' : 'idea',
      action: decision.action,
      score: choice.score + delta,
      commit: () => {
        const { refs, topic } = choice;
        const chosen = decision;
        attach(n, seed);
        const learnedTopic = learned.get(seed.project)?.get(topic);
        const prepared = chosen.action === 'prepare';
        if (!prepared) for (const s of journals) noteSource(n, s);
        const event = Number(
          n.run(
            "INSERT INTO events(project,origin,body,due,sent,day,status,expires,reason) VALUES(?,'spark','着想から試作の提案があります。',?,?,?,?,?,?)",
            seed.project,
            now,
            prepared ? null : now,
            day,
            prepared ? 'prepared' : 'unread',
            now + 3 * dayMs,
            chosen.reason,
          ).lastInsertRowid,
        );
        n.run(
          `INSERT INTO sparks(seed,event,refs,topic,state,at) VALUES(?,?,?,?,'open',?)
     ON CONFLICT(seed) DO UPDATE SET event=excluded.event,refs=excluded.refs,topic=excluded.topic,state='open',at=excluded.at`,
          seed.id,
          event,
          JSON.stringify(refs),
          topic,
          now,
        );
        if (seed.indirect) n.run('INSERT INTO indirectDrafts VALUES(?)', event);
        if (seed.watch) n.run('INSERT INTO connections VALUES(?,?)', event, seed.watch);
        if (learnedTopic && learnedTopic.cost > learnedTopic.helpful)
          n.run('INSERT INTO shortTrials(event) VALUES(?)', event);
      },
    });
  }
}

function nightTrial(body: string, c: Context, goal: string, trial: string, success: string) {
  const topics = tags(body + ' ' + c.body);
  const has = (a: string, b: string) => topics.includes(a) && topics.includes(b);
  if (c.label === '日誌・行き詰まり')
    return {
      goal: '新しい機能を増やさずに、今のつまずきを再現できる条件を絞れるか',
      trial:
        '「' + brief(c.body) + '」の直前の操作を一つ書き出して、入力を固定した場合と変えた場合を比べる。',
      success: '問題が起きる入力と起きない入力を一つずつ示せたら、元の案に戻る。',
    };
  if (has('散歩', '育成') && /歩数/.test(c.body) && c.label === '日誌・達成')
    return {
      goal: '歩数の数字に相棒の変化を添えると、今日の散歩の成果がひと目で伝わるか',
      trial: '今の歩数表示の横に相棒を置いて、1000歩を超えたときだけ一度、表情を変えてみる。',
      success: '999歩では変わらず、1001歩で一度変わり、再表示しても二重に成長しない。',
    };
  if (has('グラス', '案内'))
    return {
      goal,
      trial: '曲がり角の少し前だけ矢印を出す案と常時表示する案を、同じ架空の道順で比べる。',
      success: '分岐を三つ正しく選べて、矢印の表示時間が短くなる。',
    };
  if (has('日誌', '発信'))
    return {
      goal,
      trial: '完了した作業を一つ選び、技術用語を一つだけ減らした下書きと元の文を並べる。公開はしない。',
      success: '作ったものと使う人の変化が一文で分かり、非公開の作業名が残らない。',
    };
  return { goal, trial, success };
}

export function sparkView(n: Navi, p: string) {
  if (!n.learning(p)) return [];
  const rows = n.rows(
    `SELECT s.*,i.source,i.body,i.at received,e.expires,e.sent,e.reason decision,e.status disposition,EXISTS(SELECT 1 FROM shortTrials WHERE event=e.id) small FROM sparks s JOIN ideas i ON i.id=s.seed JOIN events e ON e.id=s.event
    WHERE i.project=? AND (s.state='saved' OR (s.state='open' AND e.status IN ('unread','prepared') AND e.expires>?)) ORDER BY s.at DESC LIMIT 30`,
    p,
    n.now(),
  );
  if (!rows.length) return [];
  const items = [...context(n, p, n.now()), ...reports(n, p)];
  const profile = n.effective(p);
  const lessons = experience(n, p);
  return rows.flatMap((s) => {
    const refs: Ref[] = JSON.parse(s.refs);
    const evidence = refs.map((r) => items.find((c) => same(c, r))).filter((c) => !!c);
    if (s.state === 'open' && refs.length !== evidence.length) return [];
    const outdated = refs.length !== evidence.length;
    const [title, goal, trial, success, later] = experiment([s.body, ...evidence.map((c) => c.body)]);
    const reason = evidence.map((c) => ({
      label: c.label,
      at: c.at,
      body: brief(c.body),
      why: match(s.body, c)?.why ?? '過去の案と共通・' + (match(evidence[0].body, c)?.why ?? '関連項目'),
    }));
    const polite = profile.tone === 'polite';
    const opener = profile.owner ? profile.owner + '、' : '';
    const work = evidence.find((c) => ['journal', 'git', 'task'].includes(c.kind));
    const memory = evidence.find((c) => ['idea', 'memory'].includes(c.kind));
    const past = memory
      ? '「' + brief(memory.body) + '」って' + (polite ? 'お話がありましたね。' : '話してたよね。')
      : '';
    const trigger =
      work?.label === '日誌・行き詰まり'
        ? '今つまずいている部分だけ、'
        : work?.label === '日誌・達成'
          ? 'この前の成果を使って、'
          : work
            ? '今の作業に合わせて、'
            : '';
    const thread = n.row(
      'SELECT w.id,w.closed,d.stage FROM connections c JOIN interests w ON w.id=c.interest LEFT JOIN diary d ON d.turn=w.entry WHERE c.event=?',
      s.event,
    );
    if (thread?.closed && s.state === 'open') return [];
    const revived = !thread && (s.sent ?? s.at) - s.received >= 30 * dayMs;
    const thought = revived && !outdated ? n.nightThought(s.seed, refs) : undefined;
    const focus = work ?? evidence[0];
    const age = Math.floor(((s.sent ?? s.at) - s.received) / dayMs);
    const connected = thread && !outdated && (evidence.find((c) => c.kind !== 'memory') ?? evidence[0]);
    const research =
      !outdated && !thread?.closed
        ? finding(
            n,
            p,
            s.body,
            evidence.map((c) => c.body).join(' '),
            s.state === 'saved' ? s.seed : undefined,
          )
        : undefined;
    const bridge = connected && memory?.kind === 'memory' && !match(s.body, connected) ? memory : undefined;
    const blocked = connected && thread.stage === 'stuck';
    const cause =
      blocked &&
      connected.body.match(/(?:原因|条件)(?:は|が)(.+?)(?:だと|と)(?:分かった|わかった|判明した)/)?.[1];
    const local = bridge
      ? {
          goal: '「' + brief(bridge.body) + '」という記憶を手がかりに、今の成果を以前の関心事に応用できるか',
          trial:
            trial +
            ' 「' +
            brief(connected.body) +
            '」から使える部分を一つだけ選び、それを使わない場合と比べる。',
          success: '使った場合に省けた操作を一つ挙げられる。差がなければこの組み合わせは保留する。',
        }
      : connected && thread.stage === 'tried'
        ? {
            goal: '前と今回で、どの条件が結果を変えたか',
            trial:
              '「' +
              brief(s.body) +
              '」と「' +
              brief(connected.body) +
              '」の手順を並べ、違いを一つだけ残して同じ入力で試す。',
            success: '変えた条件と結果の差を一組記録できる。差がなければその条件を候補から外す。',
          }
        : blocked
          ? {
              goal: '「' + brief(connected.body) + '」を手がかりに、同じ問題が起きる条件を絞れるか',
              trial:
                cause && /雑音|ノイズ/.test(cause) && /音声/.test(s.body)
                  ? '同じ短い録音を使い、静かな状態と雑音を重ねた状態で各二回認識させる。誤認識した箇所を比べる。'
                  : cause
                    ? '同じ入力を使い、「' +
                      brief(cause) +
                      '」の条件だけを変えて二度試す。どちらで問題が起きるか記録する。'
                    : '「' +
                      brief(s.body) +
                      '」が起きたときの入力を一つ固定して、「' +
                      brief(connected.body) +
                      '」に関わる条件だけを変え、前後の結果を記録する。',
              success: '条件ごとの成功・失敗を記録し、差がなければ別の原因を調べる。',
            }
          : revived && !outdated && focus
            ? nightTrial(s.body, focus, goal, trial, success)
            : undefined;
    const lesson = !outdated ? lessons.get(s.topic) : undefined;
    const small = s.small === 1;
    const compare = !small && s.state === 'open' && !!lesson?.mixed;
    const firstStep = thought?.trial ?? local?.trial ?? trial;
    const test = thought?.success ?? local?.success ?? success;
    const intro = outdated
      ? '根拠が更新されたため、今も確認できる素材だけで試し方を組み直しました。'
      : connected
        ? opener +
          '前に「' +
          brief(s.body) +
          '」' +
          (polite ? 'とお話ししていましたね。' : 'って話してたよね。') +
          '今回の手がかりは「' +
          brief(connected.body) +
          '」。' +
          (blocked
            ? polite
              ? 'この条件を切り分けてみませんか？'
              : 'ここから原因を絞ってみない？'
            : polite
              ? 'この二つを組み合わせてみませんか？'
              : 'この二つ、組み合わせてみない？')
        : revived
          ? opener +
            '「' +
            brief(focus.body) +
            '」という記録を見て、' +
            age +
            '日前の「' +
            brief(s.body) +
            '」を思い出し' +
            (polite ? 'ました。' : 'たよ。') +
            (work?.label === '日誌・行き詰まり' ? '今のつまずきを切り分けるために、' : '') +
            (polite ? '一つだけ試してみませんか？' : '一つだけ試してみない？')
          : opener +
            past +
            trigger +
            (polite ? 'まずはここから試してみませんか？' : 'ここから試してみない？');
    return [
      {
        id: s.event,
        research,
        measurements: s.state === 'saved' ? measurements(n, p, s.seed) : [],
        question: connected ? question({ stage: thread.stage, body: s.body }) : undefined,
        decision: s.decision,
        prepared: s.disposition === 'prepared',
        seed: s.seed,
        state: s.state,
        body: s.body,
        received: s.received,
        source: s.source,
        revived,
        thought,
        reason,
        title:
          connected && thread.stage === 'tried'
            ? '二つの試行を比べる'
            : blocked
              ? '行き詰まりを切り分ける'
              : title,
        goal: thought?.hypothesis ?? local?.goal ?? goal,
        stance: stance(lesson, polite),
        trial: small
          ? '「' + brief(s.body) + '」の操作前と操作後を紙に一枚ずつ描く。5分で区切る。'
          : compare
            ? firstStep + ' 前と同じ入力で、使う場面を一つだけ変えてもう一度試す。'
            : firstStep,
        success: small
          ? '二枚を見比べ、変わった点を一つ説明できる。'
          : compare
            ? test + ' どちらの条件で達成できたかを分けて記録する。'
            : test,
        later: blocked ? '原因の断定や大きな変更' : later,
        intro:
          connected && memory?.kind === 'memory'
            ? intro + ' 以前の「' + brief(memory.body) + '」という記憶も手がかりです。'
            : intro,
        retry: s.retry,
      },
    ];
  });
}

export function respond(n: Navi, p: string, op: string, event: unknown) {
  const id = number(event);
  const s = sparkView(n, p).find((x) => x.id === id);
  if (op === 'sparkDrop') {
    check(s?.state === 'saved');
    n.run("UPDATE sparks SET state='closed' WHERE event=?", id);
    return '提案を閉じました。';
  }
  check(s && s.state === 'open', '提案の根拠が更新されました。');
  if (op === 'sparkSave') rememberProposal(n, s);
  const later = op === 'sparkLater';
  check(!later || !s.retry);
  const state = later ? 'later' : op === 'sparkSave' ? 'saved' : 'pass';
  n.run("UPDATE events SET status='read' WHERE id=?", id);
  n.run(
    'UPDATE sparks SET state=?,at=?,retry=retry+? WHERE event=?',
    state,
    n.now() + (later ? 3 * dayMs : 0),
    Number(later),
    id,
  );
  return later
    ? '3日後から、まだ関連があれば一度だけ声をかけます。'
    : state === 'pass'
      ? '同じ話題の提案を30日間控えます。'
      : '企画に残しました。外部への送信はありません。';
}
