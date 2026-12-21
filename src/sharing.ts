import { compareLocal } from './outcome.ts';
import { randomUUID } from 'node:crypto';
import type { Navi } from './core.ts';
import { check, choice, number, str } from './domain.ts';
import { relation, safeExcerpt, tags } from './ideas.ts';

// Local selection only. This is deliberately independent of the Teams wire format.
const labels = { goal: '目的', later: '対象外', success: '受入条件' };
function selection(input: unknown) {
  check(input && typeof input === 'object');
  const data = input as Record<string, unknown>;
  const kind = choice(data.kind, ['agenda', 'request'] as const);
  const remote = data.remote === '' ? '' : str(data.remote, 64);
  check(
    !remote ||
      (safeExcerpt(remote) &&
        !/^(?:gh[pousr]_|github_pat_)/i.test(remote) &&
        /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(remote)),
    'Teamsの案件IDを確認してください。',
  );
  function field(key: keyof typeof labels) {
    const raw = data[key];
    check(typeof raw === 'string' && raw.length <= 600);
    const text = raw.trim();
    const scan = text.normalize('NFKC').replace(/[\s\p{Cf}]/gu, '');
    check(
      !/[\p{Cf}\x00-\x09\x0b-\x1f\x7f]/u.test(raw) &&
        safeExcerpt(text) &&
        safeExcerpt(scan) &&
        !/@|https?:|www\.|住所|電話番号|マイナンバー|口座|非公開|共有しないで|内緒|0\d{1,4}[-ー]?\d{1,4}[-ー]?\d{4}|gh[pousr]_|github_pat_|(?:password|token|secret)[:=]/i.test(
          scan,
        ),
      labels[key] + 'に個人情報・秘密・リンクの可能性があります。除いて書き直してください。',
    );
    return text;
  }
  return { kind, remote, goal: field('goal'), later: field('later'), success: field('success') };
}

const stale = '別の画面で変更または削除されました。閉じて開き直してください。';
function preview(row: any) {
  return {
    id: row.id,
    plan: row.plan,
    revision: row.revision,
    stamp: row.stamp,
    checkedAt: row.checkedAt,
    sourceChanged: !!row.sourceChanged,
    content: selection(JSON.parse(row.content)),
  };
}

// This local note never becomes a Teams verdict or part of the shareable content.
function personalView(n: Navi, row: any) {
  const d = preview(row);
  const own = n.row('SELECT decision,result,reason,at FROM personalOutcomes WHERE draft=?', d.id) ?? null;
  const { remote, goal } = d.content;
  if (!remote || own) return { ...d, own, recall: null };
  const candidates = n.rows(
    `SELECT p.decision,p.result,p.reason,p.at,s.plan,s.revision,s.content
    FROM personalOutcomes p JOIN shareReady s ON s.id=p.draft
    WHERE p.project=? AND p.remote=? AND s.checkedAt IS NOT NULL
    ORDER BY p.at DESC,p.draft DESC LIMIT 40`,
    row.project,
    remote,
  );
  for (const { content, ...note } of candidates) {
    const past = JSON.parse(content);
    // Repeated boilerplate in acceptance criteria is not evidence of a shared goal.
    const shared = relation(goal, past.goal).why.filter((k) => !k.includes(' × '));
    if (goal !== past.goal && shared.length < 2 && !tags(goal).some((t) => tags(past.goal).includes(t)))
      continue;
    return { ...d, own, recall: { ...note, topic: shared[0] ?? goal } };
  }
  return { ...d, own, recall: null };
}

export function shareCommand(n: Navi, project: string, a: Record<string, unknown>) {
  const action = choice(a.action, [
    'list',
    'open',
    'rememberOutcome',
    'forgetOutcome',
    'compare',
    'save',
    'review',
    'revoke',
    'delete',
  ] as const);
  if (action === 'list') {
    const before = a.before === undefined ? Number.MAX_SAFE_INTEGER : number(a.before);
    return n
      .rows('SELECT * FROM shareReady WHERE project=? AND id<? ORDER BY id DESC LIMIT 20', project, before)
      .map(preview);
  }
  const plan = number(a.plan);
  return n.tx(() => {
    check(
      n.row(
        'SELECT 1 FROM plans p JOIN ideas i ON p.leftId=i.id WHERE p.id=? AND i.project=?',
        plan,
        project,
      ),
      stale,
    );
    const read = () => n.row('SELECT * FROM shareReady WHERE project=? AND plan=?', project, plan);
    const row = read();
    if (action === 'open') return row ? personalView(n, row) : null;
    check(a.stamp === (row?.stamp ?? null), stale);
    if (action === 'compare') {
      check(row && row.checkedAt !== null, stale);
      const { content } = preview(row);
      check(content.kind === 'request', '確認済みの開発依頼を選んでください。');
      return compareLocal(n, project, content, a);
    }
    // Every transition rotates the edit token, including undo and re-confirmation.
    const stamp = randomUUID();
    if (action === 'rememberOutcome' || action === 'forgetOutcome') {
      check(row && (row.checkedAt !== null || action === 'forgetOutcome') && a.confirm === true, stale);
      if (action === 'forgetOutcome') {
        check(n.run('DELETE FROM personalOutcomes WHERE draft=?', row.id).changes, stale);
      } else {
        const { kind, remote } = preview(row).content;
        check(kind === 'request' && a.personalOnly === true, '本人用に残す内容を確認してください。');
        const decision = choice(a.decision, ['keep', 'change', 'drop'] as const);
        const result = str(a.result, 300),
          reason = str(a.reason, 300);
        check(
          [result, reason].every(
            (x) => safeExcerpt(x) && safeExcerpt(x.replace(/\s/g, '')) && !/[\p{Cf}\x00-\x1f]/u.test(x),
          ),
          '個人情報・秘密や制御文字を取り除いてください。',
        );
        n.run(
          `INSERT INTO personalOutcomes(draft,project,remote,decision,result,reason,at)
          VALUES(?,?,?,?,?,?,?) ON CONFLICT(draft) DO UPDATE SET decision=excluded.decision,
          result=excluded.result,reason=excluded.reason,at=excluded.at`,
          row.id,
          project,
          remote,
          decision,
          result,
          reason,
          n.now(),
        );
      }
      n.run('UPDATE shareDrafts SET stamp=? WHERE id=?', stamp, row.id);
    } else if (action === 'save') {
      const content = selection(a.content);
      check(content.goal || content.later || content.success, '共有したい内容を一つ以上入力してください。');
      const json = JSON.stringify(content);
      if (row?.content === json) return personalView(n, row);
      n.run(
        `INSERT INTO shareDrafts(project,plan,content,revision,stamp) VALUES(?,?,?,1,?)
        ON CONFLICT(project,plan) DO UPDATE SET content=excluded.content,revision=revision+1,
        stamp=excluded.stamp,checkedAt=NULL`,
        project,
        plan,
        json,
        stamp,
      );
    } else {
      check(row, stale);
      if (action === 'delete') {
        n.run('DELETE FROM shareDrafts WHERE id=?', row.id);
        return null;
      }
      const review = action === 'review';
      check(a.confirm === true && review === (row.checkedAt === null), stale);
      if (review) {
        if (row.sourceChanged) {
          check(a.sourceConfirmed === true, '元の会話に変更があります。共有する内容を再確認してください。');
          n.run('DELETE FROM shareRechecks WHERE draft=?', row.id);
        }
        const c = preview(row).content;
        check(c.remote && c.goal && c.later && c.success, '案件IDと3項目をすべて入力してください。');
      }
      n.run('UPDATE shareDrafts SET checkedAt=?, stamp=? WHERE id=?', review ? n.now() : null, stamp, row.id);
    }
    return personalView(n, read());
  });
}
