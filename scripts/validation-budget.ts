import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export const monthlyMicros = 100_000_000;
export const stateDir = join(homedir(), '.local', 'state', 'negi-navi');
function month(now: number) {
  return new Date(now + 9 * 3600000).toISOString().slice(0, 7);
}
function valid(amount: number) {
  if (!Number.isSafeInteger(amount) || amount < 1) throw Error('Invalid cost');
}
export class ValidationBudget {
  private db: DatabaseSync;
  private now: () => number;
  constructor(dir = stateDir, now = Date.now) {
    this.now = now;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(join(dir, 'validation.sqlite'));
    this.db.exec(`PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS attempts(id TEXT PRIMARY KEY,month TEXT NOT NULL,model TEXT NOT NULL,reserved INTEGER NOT NULL,estimated INTEGER);
 CREATE INDEX IF NOT EXISTS byMonth ON attempts(month);`);
    // The previous standalone trial used this marker. Account for its full allowance once.
    const marker = join(dir, 'openai-trial-1.started');
    if (existsSync(marker))
      this.db
        .prepare("INSERT OR IGNORE INTO attempts VALUES('trial',?,'gpt-4.1-mini',10000,NULL)")
        .run(month(Date.parse(readFileSync(marker, 'utf8'))));
  }
  status() {
    const current = month(this.now());
    const row = this.db
      .prepare(
        `SELECT coalesce(sum(coalesce(estimated,reserved)),0) used,
 count(*)-count(estimated) pending,coalesce(max(estimated>reserved),0) overrun FROM attempts WHERE month=?`,
      )
      .get(current)!;
    return {
      month: current,
      limit: monthlyMicros,
      used: Number(row.used),
      pending: Number(row.pending),
      overrun: Boolean(row.overrun),
    };
  }
  reserve(model: string, amount: number, id: string = randomUUID()) {
    valid(amount);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const s = this.status();
      if (s.overrun || amount > s.limit - s.used) throw Error('Monthly validation budget exhausted');
      this.db.prepare('INSERT INTO attempts VALUES(?,?,?,?,NULL)').run(id, s.month, model, amount);
      this.db.exec('COMMIT');
      return id;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  settle(id: string, estimated: number) {
    valid(estimated);
    const row = this.db
      .prepare('UPDATE attempts SET estimated=? WHERE id=? AND estimated IS NULL RETURNING reserved')
      .get(estimated, id);
    if (!row) throw Error('Invalid or already settled attempt');
    if (estimated > Number(row.reserved)) throw Error('Estimated cost exceeded reservation');
  }
  close() {
    this.db.close();
  }
}
