import type { Navi } from './core.ts';
import { boundaries } from './deliberation.ts';
export { posture, occupied, consultation } from './deliberation.ts';
import type { Ref } from './sparks.ts';

export function initiative(
  n: Navi,
  p: string,
  hold: string,
  refs: Ref[],
  score: number,
  delta: number,
  retry: boolean,
  progress = false,
) {
  const {
    dayStop: stop,
    stance: { mode, reason },
  } = boundaries(n, p);
  if (stop) return { action: 'wait', reason: stop } as const;
  const why =
    hold ||
    (mode === 'listen' && (retry || progress) ? '' : reason) ||
    (delta < 0 ? '前回の反応を考慮' : '') ||
    (!retry &&
    mode !== 'welcome' &&
    delta < 2 &&
    refs.length === 1 &&
    (refs[0].kind === 'memory' || score < 8)
      ? '今の作業との接点がまだ少ない'
      : '');
  if (why) return { action: 'prepare', reason: why } as const;
  return {
    action: 'speak',
    reason: retry
      ? '再提案の希望'
      : delta >= 2
        ? '以前役に立った話題'
        : refs.length > 1
          ? '複数の根拠がつながった'
          : '今試せる具体的な接点がある',
  } as const;
}
