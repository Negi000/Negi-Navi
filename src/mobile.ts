import { wishNotice } from './wishes.ts';
import { actionable, category, priority } from './policy.ts';
import { randomBytes } from 'node:crypto';
import type { Navi } from './core.ts';
import { check, number, localTime } from './domain.ts';
import { hold, rhythm, type Link } from './rhythm.ts';
import { sparkView } from './sparks.ts';

const minute = 60000;
const random = () => randomBytes(24).toString('base64url');
type Send = (topic: string, body: string, seq: string, click?: string) => Promise<number>;

// The recipient is configured by the local operator. Neither incoming HTTP requests
// nor imported conversations can control the upstream host or the Authorization header.
export function relay(url = 'https://ntfy.sh', token = '', request = fetch) {
  const base = new URL(url);
  check(
    base.protocol === 'https:' &&
      !base.username &&
      !base.password &&
      base.pathname === '/' &&
      !base.search &&
      !base.hash,
  );
  check(base.host.length <= 180);
  const send: Send = async (topic, body, seq, click) => {
    check(/^navi-[\w-]{32}$/.test(topic));
    const response = await request(base.origin + '/' + topic, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'X-Title': 'Negi-Navi',
        'X-Sequence-ID': seq,
        ...(click ? { 'X-Click': click } : {}),
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
      },
      body,
    });
    await response.body?.cancel();
    return response.status;
  };
  return { host: base.host, send };
}

function message(n: Navi, e: any) {
  const polite = n.effective(e.project).tone === 'polite';
  if (e.origin === 'reminder') return 'リマインダーの時間です。内容はNaviの「通知」で確認できます。';
  if (e.origin === 'rhythm-start' || e.origin === 'rhythm-end') return e.body;
  if (e.origin === 'spark') {
    if (wishNotice(n, e.project, e.id))
      return polite
        ? 'いつか一緒にやりたいことに、一歩近づけそうです。'
        : 'いつか一緒にやりたいこと、今なら一歩進めそう。';
    const spark = sparkView(n, e.project).find((s) => s.id === e.id && s.state === 'open');
    if (!spark) return '';
    if (n.energy(e.project) === 'quiet')
      return polite ? '小さな試作案を一つ用意しました。' : '小さな試作案、一つ考えておいたよ。';
    if (spark.trial.includes('5分で区切る'))
      return polite
        ? '今度は5分だけ、操作前と操作後の画面を紙に描いて比べてみませんか？'
        : '今回は5分だけ。操作前と操作後の画面を紙に描いて比べてみない？';
    if (spark.revived)
      return polite
        ? '以前の案と最近の進捗につながりがありました。今なら小さく試せそうです。'
        : '前に話してた案、今の進み具合なら試せそうだよ。最初の一歩を考えておいたよ。';
    if (spark.stance)
      return polite
        ? '以前の感想をもとに、次の試し方を考えました。'
        : 'この前の感想をヒントに、次の試し方を考えてみたよ。';
    return polite
      ? '最近のアイデアに、今の開発で試せそうなことがありました。'
      : 'この前のアイデア、今の開発に活かせそう。ひとつ試し方を考えてみたよ。';
  }
  if (e.origin.startsWith('report-')) {
    const r = n.row(
      'SELECT stage FROM reports JOIN tasks ON tasks.id=reports.task WHERE tasks.closed=0 AND tasks.project=? AND reports.task=? ORDER BY reports.id DESC LIMIT 1',
      e.project,
      Number(e.origin.slice(7)),
    );
    if (!r) return '';
    if (r.stage === 'done')
      return polite
        ? '開発の完了報告が届きました。成果を確認しましょう。'
        : '開発の完了報告が届いたよ。成果を一緒に確認しよう。';
    return polite
      ? '開発の相談が届いています。手が空いたときに確認しませんか？'
      : '開発の相談が届いたよ。手が空いたら一緒に考えよう。';
  }
  if (e.origin.startsWith('task-')) {
    const task = n.row(
      'SELECT state FROM tasks WHERE id=? AND project=? AND closed=0 AND expires>?',
      Number(e.origin.slice(5)),
      e.project,
      n.now(),
    );
    if (!task || !['attention', 'review', 'verification-wait'].includes(task.state)) return '';
    if (task.state === 'review')
      return polite
        ? '確認できる成果が届いています。手が空いた時に見てみませんか。'
        : '確認できる成果が届いてるよ。手が空いたときに見てみよう。';
    return '作業の確認が必要です。時間のあるときにNegi-Teamsを見てください。';
  }
  return '';
}

export class Mobile {
  n: Navi;
  host: string;
  private send: Send;
  private busy = false;
  private testing = false;
  constructor(n: Navi, target: ReturnType<typeof relay>) {
    this.n = n;
    this.host = target.host;
    this.send = target.send;
  }
  link(): Link | undefined {
    return this.n.row('SELECT * FROM mobile');
  }
  status(p: string) {
    const l = this.link();
    if (!l) return { host: this.host, mode: 'off' };
    if (l.project !== p) return { mode: 'other' };
    const n = this.n;
    const state = n.row(
      'SELECT state,attempts,at,next FROM deliveries WHERE event>? ORDER BY at DESC,event DESC LIMIT 1',
      l.sinceId,
    );
    const { morning, evening, weekend } = rhythm(n, l);
    return {
      host: this.host,
      mode: l.host !== this.host ? 'changed' : l.active ? 'on' : 'setup',
      tested: !!l.tested,
      adaptive: !!l.adaptive,
      startHour: l.startHour,
      endHour: l.endHour,
      limitDaily: l.limitDaily,
      pausedUntil: l.pausedUntil,
      paused: l.pausedUntil > n.now(),
      morning,
      evening,
      weekend,
      hold: hold(n, l),
      state,
    };
  }
  async command(p: string, a: any) {
    const n = this.n,
      now = n.now(),
      l = this.link();
    if (a.op === 'mobileCreate') {
      check(!l, 'すでに接続設定があります。');
      n.run(
        'INSERT INTO mobile(id,project,host,topic,updated) VALUES(1,?,?,?,?)',
        p,
        this.host,
        'navi-' + random(),
        now,
      );
      return this.pair(this.link()!);
    }
    check(l && l.project === p, '接続設定を確認してください。');
    if (a.op === 'mobileRemove') {
      n.run('DELETE FROM mobile');
      return '接続を解除しました。Android側でも古い購読を削除してください。';
    }
    check(l.host === this.host, '接続先が変わりました。再設定してください。');
    const last = n.row('SELECT COALESCE(MAX(id),0) id FROM events').id;
    switch (a.op) {
      case 'mobilePair':
        return this.pair(l);
      case 'mobileTest': {
        check(!this.testing, '通知テストを実行中です。');
        this.testing = true;
        try {
          const code = await this.send(
            l.topic,
            '接続テストです。この通知が届いたら、Naviの「受信できた」で設定を完了してください。',
            random(),
          );
          check(code >= 200 && code < 300, '通知サービスの設定を確認してください。');
          check(n.run('UPDATE mobile SET tested=1 WHERE topic=?', l.topic).changes);
          return '通知サービスが受け付けました。Androidの通知を確認してください。';
        } finally {
          this.testing = false;
        }
      }
      case 'mobileEnable':
        check(l.tested && !l.active);
        n.run('UPDATE mobile SET active=1,sinceId=?,updated=?', last, now);
        return 'これからの通知をスマホにも届けます。';
      case 'mobileSettings': {
        check(typeof a.adaptive === 'boolean');
        n.run(
          'UPDATE mobile SET startHour=?,endHour=?,adaptive=?,limitDaily=?',
          number(a.startHour, 5, 15),
          number(a.endHour, 16, 23),
          Number(a.adaptive),
          number(a.limitDaily, 1, 4),
        );
        return '声かけのペースを変更しました。';
      }
      case 'mobileSnooze':
        check(l.active);
        n.run(
          'UPDATE mobile SET pausedUntil=?,sinceId=?,updated=?',
          now + number(a.hours, 0, 168) * 3600000,
          last,
          now,
        );
        return a.hours ? 'スマホ通知を休止しました。' : 'これからの通知を再開します。';
      default:
        check(false);
    }
  }
  private pair(l: Link) {
    return { topic: l.topic, url: 'ntfy://' + l.host + '/' + l.topic + '?display=Negi-Navi' };
  }
  phoneLink?: (project: string, seq: string) => string | undefined;
  private take() {
    const n = this.n,
      now = n.now(),
      l = this.link();
    if (!l || !l.active || l.host !== this.host) return;
    n.run("UPDATE deliveries SET state='unknown' WHERE state='sending' AND at<?", now - 2 * minute);
    const rows = n.rows(
      `SELECT e.*,d.seq,d.attempts FROM events e LEFT JOIN deliveries d ON d.event=e.id
  WHERE e.project=? AND e.status='unread' AND (e.id>? OR (e.origin='reminder' AND e.due>?)) AND e.sent>=? AND e.sent>=? AND (e.expires IS NULL OR e.expires>?)
  AND (d.state IS NULL OR (d.state='retry' AND d.next<=?))
  ORDER BY (e.origin='reminder') DESC,(e.origin LIKE 'report-%') DESC,(e.origin LIKE 'task-%') DESC,e.sent DESC LIMIT 32`,
      l.project,
      l.sinceId,
      l.updated,
      l.pausedUntil,
      now - 3 * 3600000,
      now,
      now,
    );
    rows.sort((a, b) => priority(a.origin, n) - priority(b.origin, n));
    for (const e of rows) {
      if (hold(n, l, e.origin === 'reminder', category(e.origin), actionable(n, e.origin))) continue;
      const text = message(n, e);
      if (!text) continue;
      const seq = e.seq ?? random(),
        attempts = (e.attempts ?? 0) + 1;
      const day = localTime(now, n.profile().zone).day;
      n.run(
        "INSERT OR REPLACE INTO deliveries(event,seq,state,attempts,next,at,day) VALUES(?,?,'sending',?,0,?,?)",
        e.id,
        seq,
        attempts,
        now,
        day,
      );
      return { topic: l.topic, text, seq, attempts, click: this.phoneLink?.(l.project, seq) };
    }
  }
  async pump() {
    if (this.busy || !this.link()?.active) return;
    this.busy = true;
    try {
      const job = this.n.tx(() => this.take());
      if (!job) return;
      let state = 'unknown';
      try {
        const code = await this.send(job.topic, job.text, job.seq, job.click);
        if (code >= 200 && code < 300) state = 'accepted';
        else if ((code === 429 || code >= 500) && job.attempts < 3) state = 'retry';
        else state = 'failed';
      } catch {
        /* Ambiguous delivery: do not repeat a possibly accepted notification. */
      }
      const now = this.n.now();
      this.n.run(
        'UPDATE deliveries SET state=?,next=?,at=? WHERE seq=?',
        state,
        state === 'retry' ? now + job.attempts * minute : 0,
        now,
        job.seq,
      );
    } finally {
      this.busy = false;
    }
  }
}
