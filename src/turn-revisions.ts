import { randomUUID } from 'node:crypto';
import type { Navi } from './core.ts';
import { check, number, rank, str } from './domain.ts';

const lookup = /^前の会話[：:]/;
const scope = (mode: string) => mode.replace(/^extended-/, '');
const editable = (t: any) =>
  t && !t.archived && /^(local|reflection|(?:extended-)?(?:auto-)?api|(?:auto-)?gemini)$/.test(t.mode)
  && !lookup.test(t.user);

// Run inside Navi.command's transaction. A missing successor is a tombstone,
// including when SQLite removes a referenced correction.
export function reviseTurn(n: Navi, project: string, a: any) {
  check(a.confirm === true && n.learning(project));
  check(number(a.version, 0) === n.row('SELECT revision FROM settings').revision,
    '会話の設定が変わりました。開き直してください。');
  const get = (id: unknown) => n.row(
    'SELECT * FROM revisionTurns WHERE project=? AND id=?', project, number(id));
  const prior = get(a.prior);
  check(editable(prior));
  if (a.search !== undefined) {
    check(a.search && typeof a.search === 'object');
    const { lookupId, page, hit } = a.search;
    const result = revisionResults(n, project, lookupId, page);
    const current = result.items.find(t => t.id === number(hit));
    const same = (row: any, seen: any) => row && seen && row.id === seen.id &&
      row.user === seen.user && row.at === seen.at && row.mode === seen.mode;
    check(current && same(prior, a.search.original) &&
      (a.action === 'unlink' ? current.predecessor === prior.id && current.id === a.successor
        : current.id === prior.id) &&
      (a.action === 'withdraw' || same(get(a.successor), a.search.next)),
      '検索結果が変わりました。もう一度選んでください。');
  }
  if (a.action === 'unlink') {
    const next = get(a.successor);
    check(editable(next) && prior.successor === next.id && !next.revised);
    n.run('DELETE FROM turnRevisions WHERE prior=? AND successor=?', prior.id, next.id);
  } else {
    check(!prior.revised);
    let successor = null;
    if (a.action === 'replace') {
      const next = get(a.successor);
      check(editable(next) && next.id > prior.id && !next.revised && !next.predecessor
        && scope(next.mode) === scope(prior.mode), '同じ会話先の新しい発言を選んでください。');
      successor = next.id;
    } else check(a.action === 'withdraw' && a.successor == null);
    n.run('INSERT INTO turnRevisions(prior,successor) VALUES(?,?)', prior.id, successor);
  }
  // Both ends can be sources. Follow earlier links even after an unlink.
  // Rotate stamps for unchecked drafts too, so an open review cannot race an edit.
  const affected = n.rows(`WITH RECURSIVE affected(id) AS (
      SELECT ? UNION SELECT ? UNION SELECT r.prior FROM turnRevisions r JOIN affected a ON r.successor=a.id
    )
    SELECT DISTINCT d.id FROM shareDrafts d JOIN plans p ON p.id=d.plan
    JOIN ideas i ON i.id IN (p.leftId,p.rightId)
    WHERE d.project=? AND i.turn IN (SELECT id FROM affected)`,
    prior.id, a.successor ?? null, project);
  for (const draft of affected) {
    n.run('INSERT OR IGNORE INTO shareRechecks VALUES(?)', draft.id);
    n.run('UPDATE shareDrafts SET stamp=? WHERE id=?', randomUUID(), draft.id);
  }
  n.run('UPDATE settings SET revision=revision+1');
  const message = a.action === 'unlink' ? '訂正の関連付けを解除しました。'
    : a.action === 'withdraw' ? '会話検索から撤回しました。' : '訂正を会話検索に反映しました。';
  return affected.length
    ? message + ' 関連する共有の下書き' + affected.length + '件は再確認が必要です。提出済みの議題は変わりません。'
    : message;
}

function matchingTurns(n: Navi, project: string, query: string, phone: boolean) {
  const rows = n.rows(
    `SELECT id,user,at,mode,predecessor,revised,successor FROM revisionTurns
     WHERE project=? AND archived=0
       AND (?=1 OR (user NOT LIKE '前の会話：%' AND user NOT LIKE '前の会話:%'))
     ORDER BY id DESC LIMIT 500`,
    project, Number(phone),
  );
  // A hidden or unavailable intermediate turn invalidates descendants as well.
  const valid = new Set<number>();
  for (const t of [...rows].reverse()) {
    if (!t.predecessor || valid.has(t.predecessor)) valid.add(t.id);
  }
  // Newest first: an absent or invalid successor never falls back to the old text.
  const resolved = new Map<number, typeof rows[number]>();
  const found = new Map<number, typeof rows[number]>();
  for (const t of rows) {
    if (!valid.has(t.id) || lookup.test(t.user) || (phone && (t.revised || t.predecessor))) continue;
    const current = t.revised ? resolved.get(t.successor) : t;
    if (!current || scope(current.mode) !== scope(t.mode)) continue;
    resolved.set(t.id, current);
    if (rank(query, '', t.user) > 0) found.set(current.id, current);
  }
  return { rows, matches: [...found.values()].sort((a, b) => b.id - a.id) };
}

export function previousTurns(n: Navi, project: string, query: string, phone: boolean) {
  return matchingTurns(n, project, query, phone).matches.slice(0, 3);
}

// Repeat the original local lookup on demand. Never parse a saved answer into editable IDs.
export function revisionResults(n: Navi, project: string, lookupId: unknown, page: unknown) {
  check(n.learning(project), '自動記憶が停止されています。');
  const request = n.row(
    "SELECT user FROM turns WHERE project=? AND id=? AND mode='local' AND archived=0",
    project, number(lookupId),
  );
  check(request && lookup.test(request.user), 'この検索は利用できません。');
  const query = str(request.user.replace(lookup, ''), 100);
  const { rows, matches } = matchingTurns(n, project, query, false);
  const size = 8;
  const start = number(page, 0, Math.floor(499 / size)) * size;
  const choices = matches.filter(editable);
  const items = choices.slice(start, start + size).map(t => ({
    ...t,
    previous: t.predecessor ? rows.find(old => old.id === t.predecessor && editable(old)) : undefined,
  }));
  return { query, items, total: choices.length, more: start + size < choices.length,
    version: n.row('SELECT revision FROM settings').revision };
}
