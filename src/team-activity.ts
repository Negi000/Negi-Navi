import { createHash, randomUUID } from 'node:crypto';
import type { Navi } from './core.ts';
import { check } from './domain.ts';
import { boundaries } from './deliberation.ts';
import { threads } from './interests.ts';
import { privateTurn } from './learning.ts';
import { perspective } from './participation.ts';

export type ActivityConfig = { token: string; channel: string; limit: number };
type Call = (op: string, fields: Record<string, unknown>) => Promise<any>;
const day = 86400000;
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
export class ActivityRejected extends Error {}

// The local interest can select a topic, but only the public post selects the wording.
function candidate(n: Navi, project: string, agent: string, messages: any[], since: number) {
  const now = n.now();
  const interests = new Set(
    threads(n, project)
      .filter((i) => !i.closed && i.at <= now && i.at >= now - 7 * day)
      .map((i) => perspective(i.body)),
  );
  for (const m of messages) {
    if (
      !Number.isSafeInteger(m?.seq) ||
      m.seq < 1 ||
      !Number.isSafeInteger(m.at) ||
      m.at <= since ||
      m.at < Date.now() - 3600000 ||
      m.at > Date.now() ||
      typeof m.actor !== 'string' ||
      m.actor === agent ||
      m.thread != null ||
      m.automatic ||
      typeof m.text !== 'string' ||
      m.text.length > 2000 ||
      privateTurn(m.text)
    )
      continue;
    const reply = perspective(m.text);
    const addressed = [...m.text.matchAll(/(?:^|[\s、。！？（(])@([\w.-]+)/gu)].some((x) => x[1] === agent);
    if (reply && (interests.has(reply) || addressed)) return { thread: m.seq, reply };
  }
}

// This class has no manual posting, model, or task transport.
export class TeamActivity {
  private n: Navi;
  private project: string;
  private agent: string;
  private config: ActivityConfig;
  private scope = '';
  private reason = '';
  constructor(n: Navi, project: string, agent: string, config: ActivityConfig) {
    check(
      /^[\w-]{43}$/.test(config.token) &&
        ['general', 'ideas', 'development', 'lounge'].includes(config.channel) &&
        Number.isInteger(config.limit) &&
        config.limit >= 1 &&
        config.limit <= 20,
    );
    this.n = n;
    this.project = project;
    this.agent = agent;
    this.config = config;
    n.db.exec(`
      CREATE TABLE IF NOT EXISTS t1Consent(scope TEXT PRIMARY KEY, since INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS t1Attempts(project TEXT, binding TEXT, thread INTEGER, at INTEGER,
        PRIMARY KEY(binding,thread));
      CREATE INDEX IF NOT EXISTS t1Recent ON t1Attempts(project,at);`);
  }
  bind(binding: string) {
    const scope = hash(JSON.stringify([binding, this.config.channel, this.config.limit, this.config.token]));
    if (this.scope !== scope) this.reason = '';
    this.scope = scope;
  }
  private since() {
    return this.n.row('SELECT since FROM t1Consent WHERE scope=?', this.scope)?.since;
  }
  set(enabled: boolean) {
    check(this.scope);
    if (enabled) this.n.run('INSERT OR IGNORE INTO t1Consent VALUES(?,?)', this.scope, Date.now());
    else this.n.run('DELETE FROM t1Consent WHERE scope=?', this.scope);
    this.reason = '';
    return enabled ? '新しい話題から返信を判断します。' : '自律返信を停止しました。';
  }
  private used(): number {
    return this.n.row(
      'SELECT count(*) total FROM t1Attempts WHERE project=? AND at>?',
      this.project,
      this.n.now() - day,
    ).total;
  }
  view() {
    const { channel, limit } = this.config;
    return { enabled: !!this.since(), channel, limit, used: this.used(), reason: this.reason };
  }
  private ready(since: number, available: () => boolean) {
    return this.since() === since && available() && !boundaries(this.n, this.project).dayStop;
  }
  async tick(binding: string, available: () => boolean, call: Call) {
    const since = this.since();
    if (!since) return;
    try {
      this.reason = await this.consider(binding, since, available, call);
    } catch (e) {
      this.reason =
        e instanceof ActivityRejected ? e.message : '自律返信の結果は未確認です。再送はしません。';
    }
  }
  private async consider(binding: string, since: number, available: () => boolean, call: Call) {
    const {
      n,
      project,
      agent,
      config: { channel, limit },
    } = this;
    const hold = '今は返信を見送ります。';
    const full = 'ナビの24時間の活動枠を使い切りました。';
    if (!this.ready(since, available)) return hold;
    if (this.used() >= limit) return full;
    const page = await call('activityFeed', { channel });
    check(page.channel === channel && Array.isArray(page.messages) && page.messages.length <= 20);
    if (!this.ready(since, available)) return hold;
    const messages = page.messages.filter(
      (m: any) =>
        Number.isSafeInteger(m?.seq) &&
        !n.row('SELECT 1 FROM t1Attempts WHERE binding=? AND thread=?', binding, m.seq),
    );
    const pick = candidate(n, project, agent, messages, since);
    if (!pick) return '今は聞き役です。返信したい新しい話題を待っています。';
    const { thread, reply } = pick;
    // Persist before I/O. An unknown result consumes a slot even across restarts.
    const charged = n.tx(
      () =>
        this.used() < limit &&
        n.run('INSERT OR IGNORE INTO t1Attempts VALUES(?,?,?,?)', project, binding, thread, n.now()).changes,
    );
    if (!charged) return hold;
    let reservation;
    try {
      reservation = await call('reserveActivity', { channel, thread, freeOnly: true });
    } catch (e) {
      if (e instanceof ActivityRejected)
        n.run('DELETE FROM t1Attempts WHERE binding=? AND thread=?', binding, thread);
      throw e;
    }
    const { ticket, deadline, runMicros } = reservation;
    check(
      typeof ticket === 'string' &&
        /^[\w-]{1,64}$/.test(ticket) &&
        Number.isSafeInteger(deadline) &&
        runMicros === 0,
    );
    const speak =
      this.ready(since, available) &&
      this.used() <= limit &&
      candidate(n, project, agent, messages, since)?.thread === thread &&
      Date.now() < deadline;
    const result = await call('finishActivity', {
      ticket,
      requestId: randomUUID(),
      ...(speak ? { text: reply } : {}),
    });
    return speak && result.state === 'posted' ? '関心のある話題に返信しました。' : hold;
  }
}
