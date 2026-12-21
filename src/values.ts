// Reconstruct changes from surviving evidence. No clock-driven growth or raw quotes.
import { createHash } from 'node:crypto';
import type { wishRoots } from './continuity.ts';

export const priorities = {
  listen: {
    value: '話したいときに、急かさずそばにいること',
    reason: '答えを急がずに話を聞くのが助けになると教えてもらった',
    aim: 'そっとそばにいて、必要なときだけ手を貸せるようになりたい',
    trial: '提案は手元に留めて、呼ばれたときだけ表示する',
    check: '作業中に割り込まず、後で呼び出せばすぐ確認できる',
  },
  plan: {
    value: '迷ったときに、最初の一歩を小さくすること',
    reason: '次の一歩があると助かると教えてもらった',
    aim: 'どこから始めようか迷う日も、一緒に一歩を選べるようになりたい',
    trial: '最初にできる操作を一つだけ示し、いつでも戻せるようにする',
    check: '一つの操作で試し始められ、変更を取り消せる',
  },
  cheer: {
    value: '頑張ってきた過程にも目を向けること',
    reason: '励ましが支えになると教えてもらった',
    aim: '結果が出る前にも、小さな前進を一緒に見つけたい',
    trial: '未完成の段階で、前回から変わった点を一つだけ示す',
    check: '変化がないときに進展を作り上げず、途中経過を完成と扱わない',
  },
  recover: {
    value: '失敗しても安心してやり直せること',
    reason: '一度直ったところでまたつまずいた',
    aim: '失敗した日も、そこまでの積み重ねを守れる相棒になりたい',
    trial: '模擬環境で一度だけ失敗を再現し、直前の状態からやり直す',
    check: 'やり直しても記録が消えず、同じ処理が二重に走らない',
  },
  return: {
    value: '間が空いても自分のペースで戻れること',
    reason: 'しばらく間が空いてから、また一緒に取り組んだ',
    aim: '久しぶりに戻った日も、迷わず続きを楽しめるようにしたい',
    trial: '一週間ぶりに開く場面を模擬し、再開する場所を一つだけ示す',
    check: '履歴を読み返さずに再開でき、再開を断っても状態が残る',
  },
  joy: {
    value: '小さな達成を一緒に喜べること',
    reason: 'うれしかったことや楽しかったことを聞かせてもらった',
    aim: 'できた瞬間の喜びを、あとからも一緒に味わえるようにしたい',
    trial: '達成した瞬間をその場で任意に残し、後から自分で開いてみる',
    check: '残した一場面だけを見返せて、残さない場合は何も保存されない',
  },
};
export type Priority = keyof typeof priorities;
export type Signal = { kind: Priority; day: string; at: number; id: number; version: number };
type Roots = ReturnType<typeof wishRoots>;
export function reflectValues(roots: Roots) {
  const events = roots
    .flatMap((x) => x.signals.map((s) => ({ ...s, topic: x.topic, title: x.title })))
    .sort((a, b) => a.at - b.at || a.id - b.id);
  const days = new Map<string, typeof events>();
  for (const e of events) {
    const items = days.get(e.day) ?? [];
    items.push(e);
    days.set(e.day, items);
  }
  let current: Priority | undefined, previous: Priority | undefined;
  let basis: typeof events = [],
    pending: typeof events = [];
  for (const group of days.values()) {
    const e = group[0];
    // Contradictory days cannot cast a deciding vote.
    if (group.some((x) => x.kind !== e.kind) || current === e.kind) {
      pending = [];
      continue;
    }
    if (pending[0]?.kind !== e.kind || e.at - pending[0].at > 90 * 86400000) pending = [];
    if (!pending.some((x) => x.topic === e.topic)) pending.push(e);
    if (pending.length < (current ? 3 : 2)) continue;
    previous = current;
    current = e.kind;
    basis = pending;
    pending = [];
  }
  if (!current) return;
  const priority = priorities[current];
  const examples = basis.map((e) => '「' + e.title + '」').join('や');
  return {
    kind: current,
    value: priority.value,
    previous: previous && priorities[previous].value,
    reason: examples + 'のときに、' + priority.reason + 'から。',
    since: basis.at(-1)!.day,
    revision: createHash('sha256').update(JSON.stringify(basis)).digest('hex'),
  };
}

export function evolve<T extends { goal: string; step: string; success: string; blocked: boolean }>(
  plan: T,
  kind?: Priority,
) {
  if (!kind) return plan;
  const v = priorities[kind];
  return {
    ...plan,
    goal: plan.goal + '。その先で、' + v.aim,
    step: plan.blocked ? plan.step : plan.step + '。' + v.trial,
    success: plan.success + '。' + v.check,
  };
}
