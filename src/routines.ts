import { Behavior } from './behavior.ts';
import { check, str, number, normalize } from './domain.ts';

// Lessons are text-only checklists. No shell, URLs, tools or permissions are granted.
export class Routines extends Behavior {
  practices(project: string) {
    return this.rows(
      `SELECT p.*, (SELECT count(*) FROM experiences e WHERE e.practice=p.id) n
      FROM practices p WHERE project=? ORDER BY id DESC`,
      project,
    );
  }
  match(project: string, query: string, rules = this.practices(project)) {
    const text = normalize(query);
    return rules
      .filter((p) => p.status === 'active' && text.includes(p.trigger))
      .slice(0, 3);
  }
  reflect(project: string, a: any) {
    if (a.op === 'reflect') {
      const task = number(a.id),
        label = str(a.label, 40),
        trigger = normalize(label),
        body = str(a.body, 500);
      check(
        trigger.length >= 2 && this.row('SELECT id FROM tasks WHERE id=? AND project=?', task, project),
        '対象とキーワードを確認してください。',
      );
      let rule = this.row(
        "SELECT * FROM practices WHERE project=? AND trigger=? AND body=? AND status IN ('active','pending','collecting')",
        project,
        trigger,
        body,
      );
      if (!rule) {
        const id = this.run(
          "INSERT INTO practices(project,label,trigger,body,status) VALUES(?,?,?,?,'collecting')",
          project,
          label,
          trigger,
          body,
        ).lastInsertRowid;
        rule = { id, status: 'collecting' };
      }
      this.run('INSERT OR IGNORE INTO experiences VALUES(?,?,?)', rule.id, task, this.now());
      if (
        rule.status === 'collecting' &&
        this.row('SELECT count(*) n FROM experiences WHERE practice=?', rule.id).n >= 2
      )
        this.run("UPDATE practices SET status='pending' WHERE id=?", rule.id);
      return;
    }
    const id = number(a.id);
    const rule = this.row('SELECT * FROM practices WHERE project=? AND id=?', project, id);
    check(rule && rule.status === (a.op === 'revertRule' ? 'active' : 'pending'));
    if (a.op === 'acceptRule') {
      const prior = this.row(
        "SELECT id FROM practices WHERE project=? AND trigger=? AND status='active'",
        project,
        rule.trigger,
      );
      if (prior) this.run("UPDATE practices SET status='replaced' WHERE id=?", prior.id);
      this.run("UPDATE practices SET status='active',previous=? WHERE id=?", prior?.id ?? null, id);
    } else if (a.op === 'revertRule') {
      this.run("UPDATE practices SET status='undone' WHERE id=?", id);
      if (rule.previous) this.run("UPDATE practices SET status='active' WHERE id=?", rule.previous);
    } else {
      check(a.op === 'rejectRule');
      this.run("UPDATE practices SET status='rejected' WHERE id=?", id);
    }
    this.run('UPDATE settings SET revision=revision+1');
  }
}
