import type { Navi } from './core.ts';
import { finding } from './research.ts';
import { idle } from './policy.ts';
import { check, number, normalize } from './domain.ts';
import { ideaFromChat, safeExcerpt } from './ideas.ts';
import { allowed, brief, context, match, ref, type Context } from './sparks.ts';
const day = 86400000;

// Keep source identities, not a second transcript. Only a winning diary question
// needs an idea handle for the existing bookmark, feedback and planning flow.
export function attention(text: string) {
  if (
    !safeExcerpt(text) ||
    text.length > 120 ||
    /[「」?？]|誰か|友人|他人|例えば|例文|やめ|じゃない|ではない|不安|心配|病気|体調|痛み|嫌い/.test(text)
  )
    return;
  return /^.{3,}(?:が気になる|が気になっている|が気になってる|が楽しみ|を試してみたい|をいつか作りたい)(?:です|なんだ|な)?[。！!]*$/.test(
    text,
  )
    ? text
    : undefined;
}
type Thread = {
  id: number;
  project: string;
  at: number;
  idea: number | null;
  entry: number | null;
  body: string;
  topic: string;
  stage: string;
  source: string;
  closed: number;
};
export function threads(n: Navi, p: string) {
  if (!n.learning(p)) return [];
  // Only the latest prior start or completion matters. An earlier attempt
  // is still open exactly when this last relevant stage is not done.
  const rows = n.rows(
    `SELECT w.*,coalesce(d.body,i.body) body,d.topic,d.stage,i.source
 FROM interests w LEFT JOIN diary d ON d.turn=w.entry LEFT JOIN ideas i ON i.id=w.idea
 WHERE w.project=?
 AND NOT EXISTS(SELECT 1 FROM diary x WHERE x.project=w.project AND x.topic=d.topic AND x.turn>d.turn AND x.stage IN ('done','stuck','next'))
 AND (d.stage IS NULL OR d.stage!='tried' OR (
 EXISTS(SELECT 1 FROM diary a WHERE a.project=d.project AND a.topic=d.topic AND a.turn>d.turn AND a.day!=d.day AND a.stage IN ('tried','found'))
 AND coalesce((SELECT b.stage FROM diary b WHERE b.project=d.project AND b.topic=d.topic
   AND b.turn<d.turn AND b.stage IN ('stuck','next','tried','done') ORDER BY b.turn DESC LIMIT 1),'done')='done'))
 AND (w.closed=1 OR NOT EXISTS(SELECT 1 FROM sparks WHERE seed=w.idea))
 AND NOT EXISTS(SELECT 1 FROM plans WHERE leftId=w.idea OR rightId=w.idea)
 ORDER BY w.closed,w.at DESC,w.id DESC LIMIT 100`,
    p,
  ) as Thread[];
  return rows.filter((x) => allowed(x.body) && (x.entry || ideaFromChat(x.body) || attention(x.body)));
}
export function question(x: Pick<Thread, 'stage' | 'body'>) {
  const body = brief(x.body);
  return x.stage === 'tried'
    ? '「' + body + '」のあとも同じテーマを試しているね。何を比べると次に進めるだろう？'
    : x.stage === 'stuck'
      ? '「' + body + '」を再現する条件は何だろう？'
      : x.stage === 'next'
        ? '「' + body + '」の最初の一歩を小さくできるかな？'
        : '「' + body + '」を今の開発で試せるとしたら？';
}
export function interests(n: Navi, p: string) {
  return threads(n, p)
    .slice(0, 20)
    .map((x) => ({
      id: x.id,
      at: x.at,
      closed: !!x.closed,
      question: question(x),
      research: x.closed ? undefined : finding(n, p, x.body),
      source: x.entry ? '日誌' : x.source,
    }));
}
export function closeInterest(n: Navi, p: string, id: unknown, closed: boolean) {
  const item = threads(n, p).find((x) => x.id === number(id));
  check(item && !!item.closed !== closed, '関心事が更新されました。');
  n.run('UPDATE interests SET closed=? WHERE id=?', Number(closed), item.id);
  // Automatic completion also sets closed. Remember an explicit user decision separately.
  n.run(
    closed ? 'INSERT OR IGNORE INTO mutedQuestions(id) VALUES(?)' : 'DELETE FROM mutedQuestions WHERE id=?',
    item.id,
  );
  return closed ? 'この関心事を閉じました。元の記録は残ります。' : '新しい手がかりを待ちます。';
}
export function reports(n: Navi, p: string): Context[] {
  return n
    .rows(
      `SELECT r.id,r.body,r.at FROM reports r JOIN tasks t ON t.id=r.task
 WHERE t.project=? AND t.closed=0 AND r.stage='done' AND r.at>=? AND r.at<=? ORDER BY r.id DESC LIMIT 12`,
      p,
      n.now() - 7 * day,
      n.now(),
    )
    .filter((r) => allowed(r.body))
    .map((r) => ({ ...r, kind: 'report' as const, version: 1, label: 'Teams・完了報告' }));
}
export function links(n: Navi, dayKey: string) {
  const now = n.now(),
    since = now - 7 * day;
  const projects = n.rows(
    `SELECT project FROM diary WHERE at>=? UNION SELECT project FROM ideas WHERE at>=? AND speaker='本人' UNION SELECT t.project FROM reports r JOIN tasks t ON t.id=r.task WHERE r.at>=? AND r.stage='done'`,
    since,
    since,
    since,
  );
  if (n.gitContext && !projects.some((x) => x.project === n.gitContext?.project))
    projects.push({ project: n.gitContext.project });
  const out = [];
  const discovered = new Set(n.rows('SELECT seed FROM discoveries WHERE day=?', dayKey).map((r) => r.seed));
  for (const { project: p } of projects) {
    if (idle(n, p, 'spark', 15)) continue;
    const open = threads(n, p).filter((x) => !x.closed);
    if (!open.length) continue;
    const items = context(n, p, now);
    const memories = items.filter((c) => c.kind === 'memory' && c.at <= now);
    const clues = [...items, ...reports(n, p)]
      .filter((c) => c.at >= since && c.at <= now && ['journal', 'idea', 'git', 'report'].includes(c.kind))
      .sort((a, b) => b.at - a.at);
    for (const x of open) {
      if (x.idea && discovered.has(x.idea)) continue;
      const hits = clues
        .filter(
          (c) =>
            (x.stage !== 'tried' || c.key === x.topic) &&
            c.at > x.at &&
            c.body !== x.body &&
            !(c.kind === 'idea' && c.id === x.idea),
        )
        .map((c) => match(x.body, c))
        .filter((h) => !!h)
        .filter(
          (h) =>
            !/^(原因|確認|表示|予定|問題|試行|調査|実験|修正|実装|失敗|開発|完了|機能|検証|今日|明日|最近|気分)$/.test(
              h.why,
            ),
        );
      // A memory can bridge two otherwise unrelated subjects. Only offer this as a private experiment.
      if (!hits.length && !x.entry && memories.length) {
        const paths = memories
          .slice(0, 24)
          .flatMap((m) => {
            const a = match(x.body, m);
            if (!a || m.body === x.body) return [];
            const work = clues
              .slice(0, 24)
              .find(
                (c) =>
                  c.kind !== 'idea' &&
                  c.at > Math.max(m.at, x.at, now - 3 * day) &&
                  c.body !== m.body &&
                  !clues.some((z) => c.key && z.key === c.key && z.at > c.at) &&
                  match(m.body, c),
              );
            if (!work) return [];
            const b = match(m.body, work)!;
            if (
              a.why === b.why ||
              ![a.why, b.why].some((s) => s.includes(' × ')) ||
              [a.why, b.why].some((s) =>
                /^(表示|実装|開発|完了|機能|検証|今日|予定|調査|確認|改善|修正|原因)$/.test(s),
              )
            )
              return [];
            return [{ m, work, topic: a.why, score: a.score + b.score }];
          })
          .sort((a, b) => b.score - a.score);
        const path = paths[0];
        if (path)
          out.push({
            ...x,
            id: x.idea!,
            watch: x.id,
            indirect: true,
            links: [ref(path.work), ref(path.m)],
            subject: path.topic,
            points: path.score,
          });
      }
      if (!hits.length) continue;
      if (
        x.entry &&
        x.topic &&
        !normalize(hits[0].c.body).includes(x.topic) &&
        x.stage === 'stuck' &&
        !hits[0].why.includes(' × ')
      )
        continue;
      const first = hits[0];
      if (
        first.c.kind === 'journal' &&
        first.c.key &&
        clues.some((c) => c.kind === 'journal' && c.key === first.c.key && c.at > first.c.at)
      )
        continue;
      if (
        first.c.kind === 'report' &&
        x.topic &&
        normalize(first.c.body).includes(x.topic) &&
        /解決|直した|修正済|復旧/.test(first.c.body)
      )
        continue;
      const memory = memories.find(
        (m) =>
          m.at < first.c.at &&
          m.body !== x.body &&
          m.body !== first.c.body &&
          match(x.body, m) &&
          match(first.c.body, m),
      );
      const support = memory
        ? { c: memory }
        : hits.find((h) => h.c.kind !== first.c.kind && h.c.body !== first.c.body);
      out.push({
        ...x,
        id: x.idea ?? -x.id,
        watch: x.id,
        links: [ref(first.c), ...(support ? [ref(support.c)] : [])],
        subject: first.why,
        points: first.score + (support ? 6 : 0) + (x.entry ? 6 : 3),
      });
    }
  }
  return out;
}
export function attach(n: Navi, seed: any) {
  if (!seed.watch || seed.id > 0) return;
  seed.id = Number(
    n.run(
      "INSERT INTO ideas(project,source,speaker,body,key,turn,at) VALUES(?,'日誌の問い','本人',?,?,?,?)",
      seed.project,
      seed.body,
      'entry:' + seed.entry,
      seed.entry,
      seed.at,
    ).lastInsertRowid,
  );
  n.run('UPDATE interests SET idea=? WHERE id=?', seed.id, seed.watch);
}
