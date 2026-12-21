import { createHash, randomUUID } from 'node:crypto';
import type { Navi } from './core.ts';
import { check } from './domain.ts';
import { boundaries } from './deliberation.ts';
import { threads } from './interests.ts';
import { privateTurn } from './learning.ts';
import { composeReply, teamTopic } from './team-reply.ts';
import { outlook } from './wishes.ts';

export type ActivityConfig = { token: string; channel: string; limit: number };
type Call = (op: string, fields: Record<string, unknown>) => Promise<any>;
const day = 86400000;
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
export class ActivityRejected extends Error {}

// Local interests select topics. Only the priority category shapes the public proposal.
function candidate(
  n: Navi,
  project: string,
  agent: string,
  messages: any[],
  since: number,
  skip: Set<string>,
) {
  const now = n.now();
  if (!messages.length) return;
  const interests = new Set(
    threads(n, project)
      .filter((i) => !i.closed && i.at <= now && i.at >= now - 7 * day)
      .map((i) => teamTopic(i.body)),
  );
  const profile = n.effective(project);
  let voice: ReturnType<typeof outlook>;
  let loaded = false;
  let repeated = false;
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
    const topic = teamTopic(m.text);
    const addressed = [...m.text.matchAll(/(?:^|[\s、。！？（(])@([\w.-]+)/gu)].some((x) => x[1] === agent);
    if (!topic || !(interests.has(topic) || addressed)) continue;
    if (!loaded) {
      voice = outlook(n, project);
      loaded = true;
    }
    const reply = composeReply(m.text, profile, voice?.kind);
    if (!reply) continue;
    if (skip.has(hash(reply))) repeated = true;
    else return { thread: m.seq, reply };
  }
  return repeated ? 'repeat' : undefined;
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
      CREATE TABLE IF NOT EXISTS t1Wording(binding TEXT,thread INTEGER,digest TEXT,PRIMARY KEY(binding,thread));
      CREATE INDEX IF NOT EXISTS t1Recent ON t1Attempts(project,at);`);
  }
  bind(binding: string) {
    const scope = hash(
      JSON.stringify(['voice-v1', binding, this.config.channel, this.config.limit, this.config.token]),
    );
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
    const skip = new Set<string>(
      n
        .rows(
          `SELECT digest FROM t1Attempts JOIN t1Wording USING(binding,thread)
      WHERE project=? AND at>?`,
          project,
          n.now() - 7 * day,
        )
        .map((x) => x.digest),
    );
    const pick = candidate(n, project, agent, messages, since, skip);
    if (pick === 'repeat') return 'この一週間に同じ文面で返信を試みたので、今回は聞き役です。';
    if (!pick) return '今は聞き役です。返信したい新しい話題を待っています。';
    const { thread, reply } = pick;
    // Persist before I/O. An unknown result consumes a slot even across restarts.
    const charged = n.tx(() => {
      if (
        this.used() >= limit ||
        !n.run('INSERT OR IGNORE INTO t1Attempts VALUES(?,?,?,?)', project, binding, thread, n.now()).changes
      )
        return false;
      n.run('INSERT INTO t1Wording VALUES(?,?,?)', binding, thread, hash(reply));
      return true;
    });
    if (!charged) return hold;
    let reservation;
    try {
      reservation = await call('reserveActivity', { channel, thread, freeOnly: true });
    } catch (e) {
      if (e instanceof ActivityRejected)
        n.tx(() => {
          n.run('DELETE FROM t1Attempts WHERE binding=? AND thread=?', binding, thread);
          n.run('DELETE FROM t1Wording WHERE binding=? AND thread=?', binding, thread);
        });
      throw e;
    }
    const { ticket, deadline, runMicros } = reservation;
    check(
      typeof ticket === 'string' &&
        /^[\w-]{1,64}$/.test(ticket) &&
        Number.isSafeInteger(deadline) &&
        runMicros === 0,
    );
    const current = this.ready(since, available)
      ? candidate(n, project, agent, messages, since, skip)
      : undefined;
    const speak =
      this.used() <= limit &&
      current !== 'repeat' &&
      current?.thread === thread &&
      current?.reply === reply &&
      Date.now() < deadline;
    // Confirmed silence still costs a slot, but should not suppress a later
    // invitation to discuss this subject. Retain the digest on an unknown send.
    let keepWording = speak;
    try {
      const result = await call('finishActivity', {
        ticket,
        requestId: randomUUID(),
        ...(speak ? { text: reply } : {}),
      });
      if (['silent', 'duplicate', 'consecutive_limit'].includes(result.state)) keepWording = false;
      return speak && result.state === 'posted' ? '関心のある話題に返信しました。' : hold;
    } catch (e) {
      if (e instanceof ActivityRejected) keepWording = false;
      throw e;
    } finally {
      if (!keepWording) n.run('DELETE FROM t1Wording WHERE binding=? AND thread=?', binding, thread);
    }
  }
}
