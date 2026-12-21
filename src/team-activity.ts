import { createHash, randomUUID } from 'node:crypto';
import type { Navi } from './core.ts';
import { check } from './domain.ts';
import { boundaries } from './deliberation.ts';
import { threads } from './interests.ts';
import { privateTurn } from './learning.ts';
import { composeReply, teamTopic } from './team-reply.ts';
import { outlook } from './wishes.ts';

import { infer, teamPrompt, terms, type TeamModel } from './team-model.ts';

export type ActivityConfig = { model?: TeamModel; token: string; channel: string; limit: number };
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
  model?: TeamModel,
) {
  const now = n.now();
  if (!messages.length) return;
  const interests = new Set(
    model
      ? []
      : threads(n, project)
          .filter((i) => !i.closed && i.at <= now && i.at >= now - 7 * day)
          .map((i) => teamTopic(i.body)),
  );
  const profile = n.effective(project);
  let voice: ReturnType<typeof outlook>;
  let loaded = false;
  let repeated = false;
  let invitation: { thread: number; reply: string; signature: string; prompt?: undefined } | undefined;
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
    if (model) {
      const prompt = teamPrompt(n, project, agent, m.text, model);
      if (!prompt) continue;
      // Ignore cosmetic edits for deduplication, never rewrite the provider input.
      const input = prompt.input.replace(/[?？!！。]+$/u, '').trimEnd() || prompt.input;
      const signature = hash(JSON.stringify({ ...prompt, input }));
      if (skip.has(signature)) repeated = true;
      else return { thread: m.seq, signature, prompt };
      continue;
    }
    const topic = teamTopic(m.text);
    const addressed = [...m.text.matchAll(/(?:^|[\s、。！？（(])@([\w.-]+)/gu)].some((x) => x[1] === agent);
    // Interest alone is not an invitation to interrupt a status update or another pair.
    if (!topic) continue;
    if (
      !addressed &&
      (/[@＠]/u.test(m.text) ||
        !interests.has(topic) ||
        !/[?？]|どう思|どうしよう|教えて|(?:案|意見|感想|アイデア)(?:を|が)?(?:募集|聞きたい|ほしい|ください)/u.test(
          m.text,
        ))
    )
      continue;
    if (!loaded) {
      voice = outlook(n, project);
      loaded = true;
    }
    const reply = composeReply(m.text, profile, voice?.kind);
    if (!reply) continue;
    if (skip.has(hash(reply))) repeated = true;
    else if (addressed) return { thread: m.seq, reply, signature: hash(reply) };
    else invitation ??= { thread: m.seq, reply, signature: hash(reply) };
  }
  return invitation ?? (repeated ? 'repeat' : undefined);
}

// Only the dedicated activity grant can publish a generated reply.
export class TeamActivity {
  private n: Navi;
  private project: string;
  private agent: string;
  private config: ActivityConfig;
  private scope = '';
  private reason = '';
  private controller?: AbortController;
  private pricing?: ReturnType<typeof terms>;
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
    if (config.model) this.pricing = terms(config.model);
    n.db.exec(`
      CREATE TABLE IF NOT EXISTS t1Consent(scope TEXT PRIMARY KEY, since INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS t1Attempts(project TEXT, binding TEXT, thread INTEGER, at INTEGER,
        PRIMARY KEY(binding,thread));
      CREATE TABLE IF NOT EXISTS t1Wording(binding TEXT,thread INTEGER,digest TEXT,PRIMARY KEY(binding,thread));
      CREATE TABLE IF NOT EXISTS t1Inference(binding TEXT,thread INTEGER,reserved INTEGER NOT NULL,
        input INTEGER,output INTEGER,estimate INTEGER,signature TEXT NOT NULL, PRIMARY KEY(binding,thread));
      CREATE INDEX IF NOT EXISTS t1Recent ON t1Attempts(project,at);`);
  }
  bind(binding: string) {
    const scope = hash(
      JSON.stringify([
        this.pricing ?? 'voice-v1',
        binding,
        this.config.channel,
        this.config.limit,
        this.config.token,
      ]),
    );
    if (this.scope !== scope) this.reason = '';
    this.scope = scope;
  }
  private since() {
    return this.n.row('SELECT since FROM t1Consent WHERE scope=?', this.scope)?.since;
  }
  cancel() {
    this.controller?.abort();
  }
  set(enabled: boolean) {
    if (!enabled) this.cancel();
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
  private spend() {
    return this.n.row(
      `SELECT coalesce(sum(reserved),0) reserved,coalesce(sum(estimate),0) estimated,
      count(*)-count(estimate) unknown,coalesce(sum(input),0) input,coalesce(sum(output),0) output,
      max(estimate>reserved) overrun FROM t1Attempts JOIN t1Inference USING(binding,thread)
      WHERE project=? AND at>?`,
      this.project,
      this.n.now() - day,
    );
  }
  private funded() {
    if (!this.pricing) return true;
    const usage = this.spend();
    return !usage.overrun && usage.reserved + this.pricing.run <= this.pricing.daily;
  }
  view() {
    const { channel, limit } = this.config;
    return {
      enabled: !!this.since(),
      channel,
      limit,
      pricing: this.pricing,
      spending: this.pricing && this.spend(),
      used: this.used(),
      reason: this.reason,
    };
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
      config: { channel, limit, model },
    } = this;
    const hold = '今は返信を見送ります。';
    const full = 'ナビの24時間の活動枠を使い切りました。';
    if (!this.ready(since, available)) return hold;
    if (this.used() >= limit) return full;
    if (!this.funded()) return 'ナビの24時間の推論予算が不足しています。';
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
    if (model)
      for (const row of n.rows(
        `SELECT signature FROM t1Attempts JOIN t1Inference USING(binding,thread)
      WHERE project=? AND at>?`,
        project,
        n.now() - 7 * day,
      ))
        skip.add(row.signature);
    const pick = candidate(n, project, agent, messages, since, skip, model);
    if (pick === 'repeat') return 'この一週間に同じ内容を扱ったので、今回は聞き役です。';
    if (!pick) return '今は聞き役です。返信したい新しい話題を待っています。';
    const { thread, signature } = pick;
    const price = this.pricing;
    // Persist before I/O. An unknown result consumes a slot even across restarts.
    const charged = n.tx(() => {
      if (
        !this.funded() ||
        this.used() >= limit ||
        !n.run('INSERT OR IGNORE INTO t1Attempts VALUES(?,?,?,?)', project, binding, thread, n.now()).changes
      )
        return false;
      n.run('INSERT INTO t1Wording VALUES(?,?,?)', binding, thread, signature);
      if (price)
        n.run(
          'INSERT INTO t1Inference(binding,thread,reserved,signature) VALUES(?,?,?,?)',
          binding,
          thread,
          price.run,
          signature,
        );
      return true;
    });
    if (!charged) return hold;
    let reservation;
    try {
      reservation = await call('reserveActivity', {
        channel,
        thread,
        ...(price ? { expectedMicros: price.run } : { freeOnly: true }),
      });
    } catch (e) {
      if (e instanceof ActivityRejected)
        n.tx(() => {
          n.run('DELETE FROM t1Inference WHERE binding=? AND thread=?', binding, thread);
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
        runMicros === (price?.run ?? 0),
    );
    const valid = () => {
      if (!this.ready(since, available) || this.used() > limit || Date.now() >= deadline) return false;
      const current = candidate(n, project, agent, messages, since, skip, model);
      return current !== 'repeat' && current?.thread === thread && current?.signature === signature;
    };
    let reply = pick.reply;
    let reason = hold;
    if (model && pick.prompt && valid() && deadline - Date.now() > 5000) {
      this.controller = new AbortController();
      const signal = AbortSignal.any([
        this.controller.signal,
        AbortSignal.timeout(Math.min(40000, deadline - Date.now() - 1000)),
      ]);
      try {
        reply = await infer(model, pick.prompt, signal, (input, output, estimated) => {
          n.run(
            'UPDATE t1Inference SET input=?,output=?,estimate=? WHERE binding=? AND thread=?',
            input,
            output,
            estimated,
            binding,
            thread,
          );
        });
        if (!reply || skip.has(hash(reply))) reply = undefined;
      } catch {
        reason = '推論を中止しました。予約枠は保持します。';
      } finally {
        this.controller = undefined;
      }
    }
    const speak = !!reply && valid();
    if (model && speak && reply)
      n.run('UPDATE t1Wording SET digest=? WHERE binding=? AND thread=?', hash(reply), binding, thread);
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
      return speak && result.state === 'posted' ? '関心のある話題に返信しました。' : reason;
    } catch (e) {
      if (e instanceof ActivityRejected) keepWording = false;
      throw e;
    } finally {
      if (!keepWording) n.run('DELETE FROM t1Wording WHERE binding=? AND thread=?', binding, thread);
    }
  }
}
