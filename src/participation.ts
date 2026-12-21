import type { Navi } from './core.ts';
import { boundaries } from './deliberation.ts';
import { rhythm } from './rhythm.ts';
import { threads } from './interests.ts';

export type Mode = 'pending' | 'auto' | 'pause' | 'decline';
const away = (reason: string) => ({ join: false, reason });
const join = (reason: string) => ({ join: true, reason });

// Membership doesn't mean permission to interrupt the owner, speak, or run a task.
export function participation(n: Navi, p: string, mode: Mode, active: boolean) {
  if (mode === 'pending') return away('招待への返事を待っています。');
  if (mode === 'decline') return away('今回は参加しません。');
  if (mode === 'pause') return away('手動で離席中です。');
  const b = boundaries(n, p);
  if (b.stop) return away(b.stop + '。今はそばで静かにしています。');
  if (b.silent) return away('静かな時間なので、今はおやすみ中。');
  if (b.stance.mode === 'consult') return away('先に、届いている開発相談を一緒に考えたいな。');
  if (b.dayStop && b.dayStop !== '会話直後') return away(b.dayStop);
  // Keep a short exchange from repeatedly toggling presence. Returning can wait.
  if (b.dayStop && !active) return away('今の会話が落ち着いてから戻ります。');
  const profile = n.effective(p);
  const link = n.row('SELECT project,adaptive,startHour,endHour FROM mobile WHERE project=?', p);
  const { morning, evening, now } = rhythm(
    n,
    link ?? { project: p, adaptive: 1, startHour: profile.quietEnd, endHour: profile.quietStart },
  );
  const afterHours =
    ((morning.learned || link) && now < morning.minutes) ||
    ((evening.learned || link) && now >= evening.minutes);
  const working = b.stance.mode === 'watch';
  const recent = !!n.row(
    'SELECT 1 FROM turns WHERE project=? AND archived=0 AND at BETWEEN ? AND ? LIMIT 1',
    p,
    n.now() - 3600000,
    n.now(),
  );
  if (afterHours && !working && !recent) return away('いつもの活動時間まで休んでいます。');
  if (working) return join('開発が動いているので、チームの続きを見てきます。');
  const curious = threads(n, p).some((i) => !i.closed && i.at >= n.now() - 7 * 86400000);
  if (!curious && !recent && ['listen', 'gentle'].includes(b.stance.mode))
    return away('今は聞き役でいたいから、新しい動きがあるまで待つね。');
  if (curious) return join('気になっていることがあるから、みんなの考えも聞いてみたいな。');
  if (recent) return join('さっきの話がひと段落したので、チームの様子も見てきます。');
  return join('いつもの活動時間なので、届いた意見を静かに読んでいます。');
}

// Only public subject matter selects a suggestion. Never interpolate private sources.
export function perspective(text: string) {
  if (/歩数|散歩/.test(text))
    return '私は、実際の歩数を集める前に、架空の歩数で表情の切り替わりを試したいな。境目の前後で見比べられるとわかりやすいと思う。';
  if (/通知|声かけ/.test(text))
    return '私は、集中している間はそっとしておいて、あとでまとめて読める方がうれしいな。';
  if (/失敗|再現|不具合/.test(text))
    return 'まず一度だけでも同じ失敗を再現して、直す前と後で比べられるようにしたいな。';
  if (/色|画面|見た目/.test(text))
    return '私は、色を変えたときに文字が読みやすいか、明るい画面と暗い画面の両方で確かめたいな。';
  return '';
}
