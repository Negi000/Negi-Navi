import type { Navi } from './core.ts';
import { boundaries } from './deliberation.ts';

// All callbacks are local writes inside the tick transaction. Comparing options has no side effects.
export type Option = {
  kind: 'reservation' | 'development' | 'retry' | 'progress' | 'idea' | 'routine';
  action: 'speak' | 'prepare';
  score: number;
  commit: () => void;
};
const order = { reservation: 0, development: 1, retry: 2, progress: 3, idea: 4, routine: 5 };
export function choose(options: Option[]) {
  const sorted = [...options].sort(
    (a, b) =>
      order[a.kind] - order[b.kind] ||
      Number(a.action === 'prepare') - Number(b.action === 'prepare') ||
      b.score - a.score,
  );
  const reservations = sorted.filter((o) => o.kind === 'reservation');
  const work = sorted.find((o) => o.kind === 'development');
  const primary = reservations.length ? reservations : work ? [work] : [];
  const ideas = sorted.filter((o) => o.kind !== 'reservation' && o.kind !== 'development');
  if (primary.length) {
    const background = ideas.find((o) => o.action === 'prepare');
    return background ? [...primary, background] : primary;
  }
  return ideas.slice(0, 1);
}

// Derive the state from current evidence. No second record of private text or stale mood.
export function attentionState(n: Navi, p: string, prepared: boolean, curious: boolean) {
  const { focus, silent, paused, stop: gate, stance, dayStop } = boundaries(n, p);
  const state = (mode: string, label: string, reason: string) => ({ mode, label, reason });
  if (focus) return state('rest', '見守り中', '集中時間が終わるまで待ちます。');
  if (silent) return state('sleep', 'おやすみ中', '静かな時間なので声かけを控えます。');
  if (paused) return state('paused', '休止中', '設定に合わせてアイデアの先回りを休んでいます。');
  if (gate) return state('rest', '聞き役', '今は新しい話を持ち出さず、休息を優先します。');
  if (stance.mode === 'consult')
    return state('consult', '相談を優先', '開発の相談が残っているので、新しい案は企画に留めます。');
  if (stance.mode === 'watch')
    return state('watch', '見守り中', stance.reason + 'なので、提案の割り込みを控えます。');
  if (prepared)
    return state('ready', '企画に準備済み', '関連する進展があったら、話すタイミングをもう一度考えます。');
  const stop = dayStop;
  if (stop) return state('wait', '待機中', stop + 'のため、今は新しい提案を控えます。');
  if (stance.mode === 'gentle')
    return state('gentle', '控えめ', '最近の反応を踏まえて、提案は企画だけに残します。');
  if (stance.mode === 'listen')
    return state('listen', '聞き役', '最近の希望を踏まえて、新しい案はまず企画に残します。');
  if (curious) return state('curious', '手がかり待ち', '気に留めた問いと結びつく進展を待っています。');
  return state('idle', 'ひと休み', '今は新しく持ち出す話題がありません。');
}
