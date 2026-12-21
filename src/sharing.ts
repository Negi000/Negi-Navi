import { compareLocal } from './outcome.ts';
import { randomUUID } from 'node:crypto';
import type { Navi } from './core.ts';
import { check, choice, number, str } from './domain.ts';
import { safeExcerpt } from './ideas.ts';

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
    content: selection(JSON.parse(row.content)),
  };
}

export function shareCommand(n: Navi, project: string, a: Record<string, unknown>) {
  const action = choice(a.action, ['list', 'open', 'compare', 'save', 'review', 'revoke', 'delete'] as const);
  if (action === 'list') {
    const before = a.before === undefined ? Number.MAX_SAFE_INTEGER : number(a.before);
    return n
      .rows('SELECT * FROM shareDrafts WHERE project=? AND id<? ORDER BY id DESC LIMIT 20', project, before)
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
    const read = () => n.row('SELECT * FROM shareDrafts WHERE project=? AND plan=?', project, plan);
    const row = read();
    if (action === 'open') return row ? preview(row) : null;
    check(a.stamp === (row?.stamp ?? null), stale);
    if (action === 'compare') {
      check(row && row.checkedAt !== null, stale);
      const { content } = preview(row);
      check(content.kind === 'request', '確認済みの開発依頼を選んでください。');
      return compareLocal(n, project, content, a);
    }
    // Every transition rotates the edit token, including undo and re-confirmation.
    const stamp = randomUUID();
    if (action === 'save') {
      const content = selection(a.content);
      check(content.goal || content.later || content.success, '共有したい内容を一つ以上入力してください。');
      const json = JSON.stringify(content);
      if (row?.content === json) return preview(row);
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
        const c = preview(row).content;
        check(c.remote && c.goal && c.later && c.success, '案件IDと3項目をすべて入力してください。');
      }
      n.run('UPDATE shareDrafts SET checkedAt=?, stamp=? WHERE id=?', review ? n.now() : null, stamp, row.id);
    }
    return preview(read());
  });
}
