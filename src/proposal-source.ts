import type { Navi } from './core.ts';
export type JournalSource = { turn: number; version: number };
// Same-day talk postpones contact. A delivered proposal consumes that version.
// Neither check applies to a requested retry, reservation or Teams question.
export function covered(n: Navi, s: JournalSource, day: string, now: number) {
  return !!n.row(
    `SELECT 1 FROM echoes WHERE turn=? AND root IS NOT NULL AND (day=? OR at>?)
 UNION ALL SELECT 1 FROM proposalSources WHERE turn=? AND version=? LIMIT 1`,
    s.turn,
    day,
    now - 6 * 3600000,
    s.turn,
    s.version,
  );
}
export function noteSource(n: Navi, s: JournalSource) {
  n.run('INSERT OR REPLACE INTO proposalSources(turn,version) VALUES(?,?)', s.turn, s.version);
}
