import { choose, type Option } from './attention.ts';
import { timeline } from './progress.ts';
import { notificationStats, persona, priority, silenced, resting } from './policy.ts';
import { Store } from './store.ts';
import {
  check,
  dimension,
  keys,
  lessons,
  choice,
  str,
  number,
  quiet,
  localTime,
  isPrompt,
  states,
  parseSnapshot,
  type Lesson,
  type State,
} from './domain.ts';

export class Behavior extends Store {
  now: () => number;
  constructor(file: string, clock = Date.now) {
    super(file);
    this.now = clock;
  }
  traits(project: string) {
    return this.rows(
      'SELECT name,value FROM memories JOIN traits ON memory=memories.id WHERE project=?',
      project,
    );
  }
  effective(project?: string) {
    return persona(this, project);
  }
  // A feedback item can support one proposal. Rejecting it consumes the evidence.
  learn(turn: number, key: Lesson) {
    const prior = this.row('SELECT lesson FROM evidence WHERE turn=?', turn);
    if (prior) {
      check(prior.lesson === key, 'この会話はすでに評価済みです。');
      return '記録済みです。';
    }
    const now = this.now();
    const existing = this.row(
      "SELECT id,status FROM proposals WHERE lesson=? AND status IN ('active','pending')",
      key,
    );
    this.run(
      'INSERT INTO evidence(turn,lesson,at,proposal) VALUES(?,?,?,?)',
      turn,
      key,
      now,
      existing?.id ?? null,
    );
    if (existing)
      return existing.status === 'active' ? 'すでに反映しています。' : '成長の画面で確認できます。';
    const since = now - 30 * 86400000;
    if (
      this.row('SELECT count(*) n FROM evidence WHERE lesson=? AND proposal IS NULL AND at>=?', key, since)
        .n < 2
    )
      return '希望を記録しました。もう一度同じ希望があれば、習慣にするか相談します。';
    const id = Number(
      this.run(
        "INSERT INTO proposals(lesson,axis,status,at) VALUES(?,?,'pending',?)",
        key,
        dimension(key),
        now,
      ).lastInsertRowid,
    );
    this.run('UPDATE evidence SET proposal=? WHERE lesson=? AND proposal IS NULL AND at>=?', id, key, since);
    return '「' + lessons[key] + '」を提案しました。成長の画面で選べます。';
  }
  decide(id: number, action: string) {
    const p = this.row('SELECT * FROM proposals WHERE id=?', id);
    check(p && p.status === (action === 'undo' ? 'active' : 'pending'), 'すでに状態が変わりました。');
    if (action === 'reject') this.run("UPDATE proposals SET status='rejected' WHERE id=?", id);
    else if (action === 'approve') {
      const old = this.row("SELECT id FROM proposals WHERE axis=? AND status='active'", p.axis);
      if (old) this.run("UPDATE proposals SET status='replaced' WHERE id=?", old.id);
      this.run("UPDATE proposals SET status='active',previous=? WHERE id=?", old?.id ?? null, id);
    } else {
      check(action === 'undo');
      this.run("UPDATE proposals SET status='undone' WHERE id=?", id);
      if (p.previous)
        this.run("UPDATE proposals SET status='active' WHERE id=? AND status='replaced'", p.previous);
    }
    this.run('UPDATE settings SET revision=revision+1');
  }
  enqueue(project: string, body: string, nonce: string) {
    const old = this.row('SELECT * FROM tasks WHERE nonce=?', nonce);
    if (old) {
      check(old.project === project && old.body === body, '同じ受付番号に別の依頼があります。');
      return old.id;
    }
    return Number(
      this.run('INSERT INTO tasks(project,body,nonce,at) VALUES(?,?,?,?)', project, body, nonce, this.now())
        .lastInsertRowid,
    );
  }
  snapshot(project: string, id: number, data: unknown) {
    const task = this.row('SELECT * FROM tasks WHERE id=? AND project=? AND closed=0', id, project);
    check(task);
    const { at, expires, key } = parseSnapshot(data, this.now());
    if (at === task.observed && task.state === key) return;
    check(at > task.observed, '過去の観測は採用できません。');
    this.run("UPDATE events SET status='cancelled' WHERE origin=? AND status='pending'", 'wait-' + id);
    const origin = 'task-' + id;
    if (key === task.state && task.expires > this.now()) {
      this.run('UPDATE tasks SET observed=?,expires=? WHERE id=?', at, expires, id);
      this.run("UPDATE events SET expires=? WHERE origin=? AND status='pending'", expires, origin);
      return;
    }
    this.run("UPDATE events SET status='cancelled' WHERE origin=? AND status='pending'", origin);
    const lastPrompt = key === 'unknown' || isPrompt(key) ? task.lastPrompt : '';
    this.run(
      'UPDATE tasks SET state=?,observed=?,expires=?,lastPrompt=? WHERE id=?',
      key,
      at,
      expires,
      lastPrompt,
      id,
    );
    if (isPrompt(key) && key !== lastPrompt)
      this.run(
        'INSERT INTO events(project,origin,body,due,expires) VALUES(?,?,?,?,?)',
        project,
        origin,
        '依頼 #' + id + ' は' + states[key] + 'です。Negi-Teamsで確認してください。',
        this.now(),
        expires,
      );
  }
  // Local inbox is the delivery boundary. Nothing here calls an LLM or controls a PC.
  reflectOvernight(_now: number, _day: string, _hour: number, _zone: string) {}
  considerIdeas(_options: Option[], _now: number, _day: string, _hold: string) {}
  tick() {
    return this.tx(() => {
      const now = this.now(),
        p = this.effective(),
        { hour, day } = localTime(now, p.zone);
      this.run(
        "UPDATE events SET status='expired',reason='期限切れ' WHERE status='pending' AND expires<=?",
        now,
      );
      this.run('DELETE FROM timing WHERE at<=?', now - 30 * 86400000);
      this.run('DELETE FROM dayStyle WHERE day<?', day);
      this.run('DELETE FROM dayQuiet WHERE day<?', day);
      this.run('DELETE FROM candidates WHERE at<=?', now - 30 * 86400000);
      this.reflectOvernight(now, day, hour, p.zone);
      // One follow-up per unsubmitted request, even across restarts.
      this.run(
        `INSERT INTO events(project,origin,body,due)
        SELECT project,'wait-'||id,'依頼 #'||id||' を受け付けてから1日経ちました。まだ未送信です。',?
        FROM tasks WHERE closed=0 AND observed=0 AND at<=?
        AND NOT EXISTS(SELECT 1 FROM dispatch WHERE task=tasks.id)
        AND NOT EXISTS(SELECT 1 FROM events WHERE origin='wait-'||tasks.id)`,
        now,
        now - 86400000,
      );
      const focus = this.row('SELECT focus FROM settings').focus;
      this.run('DELETE FROM retiredUsage WHERE sent<?', now - 2 * 86400000);
      const stats = notificationStats(this, day);
      const pause = focus > now ? '集中中' : quiet(hour, p) ? '静かな時間' : '';
      const hold =
        pause ||
        (!p.proactive
          ? '提案を停止中'
          : stats.total >= p.daily
            ? '本日の上限'
            : stats.last != null && now - stats.last < p.cooldown * 60000
              ? '通知間隔'
              : '');
      const due = this.rows("SELECT * FROM events WHERE status='pending' AND due<=? ORDER BY due,id", now);
      const options: Option[] = [];
      const eligible = [];
      for (const e of due) {
        let reason = e.origin === 'reminder' ? pause : hold;
        if (e.origin !== 'reminder' && silenced(this, e.project)) reason = '今日の声かけは休止中';
        if (!reason && e.origin !== 'reminder' && resting(this, e.project)) reason = '休息を優先';
        if (
          !reason &&
          e.origin !== 'reminder' &&
          stats.last != null &&
          now - stats.last < this.effective(e.project).cooldown * 60000
        )
          reason = '通知間隔';
        if (reason) {
          if (e.reason !== reason) this.run('UPDATE events SET reason=? WHERE id=?', reason, e.id);
          continue;
        }
        eligible.push(e);
        options.push({
          kind: e.origin === 'reminder' ? 'reservation' : 'development',
          action: 'speak',
          score: -priority(e.origin, this),
          commit: () => {
            this.run("UPDATE events SET sent=?,day=?,status='unread',reason=NULL WHERE id=?", now, day, e.id);
            if (e.origin.startsWith('task-'))
              this.run('UPDATE tasks SET lastPrompt=state WHERE id=?', Number(e.origin.slice(5)));
          },
        });
      }
      if (!pause && p.proactive)
        this.considerIdeas(options, now, day, hold || (eligible.length ? '予約・開発連絡を優先' : ''));
      const selected = choose(options);
      for (const [i, e] of eligible.entries()) {
        if (!selected.includes(options[i]) && e.reason !== '順番待ち')
          this.run("UPDATE events SET reason='順番待ち' WHERE id=?", e.id);
      }
      for (const item of selected) item.commit();
    });
  }
  // Run inside transaction.
  change(project: string, a: any) {
    const id = () => number(a.id),
      now = this.now();
    switch (a.op) {
      case 'feedback': {
        check(this.row('SELECT id FROM turns WHERE project=? AND id=?', project, id()));
        return this.learn(id(), choice(a.lesson, keys));
      }
      case 'approve':
      case 'reject':
      case 'undo':
        this.decide(id(), a.op);
        break;
      case 'queue':
        return this.enqueue(project, str(a.body, 2000), str(a.nonce, 100));
      case 'snapshot':
        this.snapshot(project, id(), a.data);
        break;
      case 'archive':
        this.run(
          "UPDATE events SET status='cancelled' WHERE project=? AND origin=? AND status IN ('pending','unread')",
          project,
          'report-' + id(),
        );
        check(this.run('UPDATE tasks SET closed=1 WHERE id=? AND project=?', id(), project).changes);
        this.run(
          "UPDATE events SET status='cancelled' WHERE status='pending' AND origin IN (?,?)",
          'task-' + id(),
          'wait-' + id(),
        );
        break;
      case 'focus':
        this.run('UPDATE settings SET focus=?', now + 60000 * number(a.minutes, 0, 1440));
        break;
      case 'remind':
        this.run(
          "INSERT INTO events(project,origin,body,due) VALUES(?,'reminder',?,?)",
          project,
          str(a.body, 500),
          now + number(a.minutes, 1, 525600) * 60000,
        );
        break;
      case 'read':
      case 'cancel':
        check(
          this.run(
            'UPDATE events SET status=? WHERE id=? AND project=? AND status=?',
            a.op === 'read' ? 'read' : 'cancelled',
            id(),
            project,
            a.op === 'read' ? 'unread' : 'pending',
          ).changes,
        );
        break;
      default:
        check(false, '未対応の操作です。');
    }
  }
  taskList(project: string) {
    return this.rows(
      'SELECT id,body,at,observed,state,expires,(SELECT status FROM dispatch WHERE task=tasks.id) delivery,(SELECT seq FROM tracking WHERE task=tasks.id) tracked, EXISTS(SELECT 1 FROM untracked WHERE task=tasks.id) wrongRoute FROM tasks WHERE project=? AND closed=0 ORDER BY id DESC',
      project,
    ).map((t) => {
      const reports = t.delivery ? timeline(this, t.id) : [];
      const latest = reports[0];
      return {
        ...t,
        reports,
        label:
          t.wrongRoute && !latest?.stage
            ? 'Teams受付済み・チャット外のため追跡不可'
            : t.tracked > 0 && !latest && t.delivery === 'unknown'
              ? '受信ログ確認済み・報告待ち'
              : latest
                ? latest.status
                  ? (
                      {
                        accepted: '回答受付済み・次の報告待ち',
                        unknown: '回答の到達未確認',
                        rejected: '回答の受付失敗',
                      } as Record<string, string>
                    )[latest.status]
                  : latest.label
                : !t.observed
                  ? t.delivery === 'accepted'
                    ? t.tracked == null
                      ? 'Teams受付済み・進捗未確認'
                      : t.tracked === 0
                        ? 'Teams受付済み・受信ログ待ち'
                        : '受信ログ確認済み・報告待ち'
                    : t.delivery === 'rejected'
                      ? 'Teams受付失敗'
                      : t.delivery
                        ? '到達未確認・再送なし'
                        : '受付済み・未送信'
                  : t.expires <= this.now()
                    ? '状態不明（再確認が必要）'
                    : states[t.state as State],
      };
    });
  }
}
