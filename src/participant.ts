import {development,developmentSchema} from './team-development.ts';
import { boundaries } from './deliberation.ts';
import { teamMeeting } from './team-meeting.ts';
import {agenda,agendaSchema} from './team-agenda.ts';
import { teamModel } from './team-model.ts';
import { TeamActivity, ActivityRejected, type ActivityConfig } from './team-activity.ts';
import { previewQuotes } from './quote-review.ts';
import { teamSpace } from './team-space.ts';
import { randomUUID, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Navi } from './core.ts';
import { InputError, check, number, str } from './domain.ts';
import { participation, perspective, type Mode } from './participation.ts';
import { privateTurn } from './learning.ts';

const id = (s: unknown): s is string => typeof s === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(s);
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
type Config = {
  project: string;
  remote: string;
  agent: string;
  port: number;
  token: string;
  activity?: ActivityConfig;
};
type State = 'invited' | 'active' | 'away' | 'declined';
type Status = {
  meetingVersion?: number;
  ownerReplyVersion?: number;
  ownerQuestion?: {agendaId:string;questionId:string};
  meetingInvites?: number;
  developmentVersion?: number;
  continuityVersion?: number;
  agendaVersion?: number;
  state: State;
  epoch: string;
  access: 'read' | 'speak';
  cursor: number;
  expiresAt: number;
};
class Denied extends Error {}
class Incompatible extends Error {}
function valid(test: unknown): asserts test {
  if (!test) throw new Incompatible();
}
export function fromEnv(n: Navi, env: NodeJS.ProcessEnv) {
  if (!env.NAVI_T1_TOKEN_FILE) return;
  let activity: ActivityConfig | undefined;
  if (env.NAVI_T1_ACTIVITY_FILE) {
    try {
      activity = {
        model: teamModel(env),
        token: readFileSync(env.NAVI_T1_ACTIVITY_FILE, 'utf8').trim(),
        channel: env.NAVI_T1_ACTIVITY_CHANNEL ?? '',
        limit: Number(env.NAVI_T1_ACTIVITY_LIMIT ?? 3),
      };
    } catch {
      console.error('自律返信を無効にしました。専用鍵と推論設定を確認してください。');
    }
  }
  try {
    return new Participant(n, {
      activity,
      project: str(env.NAVI_T1_PROJECT, 60),
      remote: str(env.NAVI_T1_REMOTE, 64),
      agent: str(env.NAVI_T1_AGENT, 64),
      port: Number(env.NAVI_T1_PORT ?? 8790),
      token: readFileSync(env.NAVI_T1_TOKEN_FILE, 'utf8').trim(),
    });
  } catch {
    console.error('Teams参加を無効にしました。NAVI_T1 の設定と招待ファイルを確認してください。');
    return;
  }
}
export class Participant {
  readonly project: string;
  private n: Navi;
  private c: Config;
  private activity?: TeamActivity;
  private transport: typeof fetch;
  private status?: Status;
  private binding = '';
  private mode: Mode = 'pending';
  private reason = '接続を確認しています。';
  private error = '';
  private stopped = false;
  private pending?: Promise<unknown>;
  private due = 0;
  private failures = 0;
  private lastPolled = 0;
  constructor(n: Navi, c: Config, transport = fetch) {
    check(
      id(c.agent) && id(c.remote) && /^[\w-]{43}$/.test(c.token),
      'Teams参加者の設定を確認してください。',
    );
    number(c.port, 1, 65535);
    this.n = n;
    this.c = { ...c };
    this.project = c.project;
    this.transport = transport;
    if (c.activity) {
      try {
        check(c.activity.token !== c.token);
        this.activity = new TeamActivity(n, c.project, c.agent, c.activity);
      } catch {
        console.error('自律返信を無効にしました。専用鍵とチャンネル、上限を確認してください。');
      }
    }
    n.db.exec(`
  ${agendaSchema}
  ${developmentSchema}
  CREATE TABLE IF NOT EXISTS t2Later(binding TEXT PRIMARY KEY,questionId TEXT,untilAt INTEGER);
  CREATE TABLE IF NOT EXISTS t1Settings(binding TEXT PRIMARY KEY,mode TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS t1Inbox(binding TEXT, event TEXT, seq INTEGER, topic TEXT, actor TEXT, body TEXT, at INTEGER, PRIMARY KEY(binding,event), UNIQUE(binding,seq));
  CREATE TABLE IF NOT EXISTS t1Out(binding TEXT,event TEXT,kind TEXT,digest TEXT,request TEXT,sent INTEGER DEFAULT 0,PRIMARY KEY(binding,event,kind));
  `);
  }
  private async call(op: string, fields: Record<string, unknown> = {}) {
    const c = this.c;
    const automatic = ['activityFeed', 'reserveActivity', 'finishActivity'].includes(op);
    const token = automatic ? c.activity?.token : c.token;
    valid(token);
    const r = await this.transport('http://127.0.0.1:' + c.port + '/participants/v1', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(4000),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: 1, project: c.remote, op, ...fields }),
    });
    if (automatic && [400, 401, 403, 404, 409].includes(r.status)) {
      const result = (await r.json()) as any;
      valid(result?.version === 1 && typeof result.error === 'string');
      throw new ActivityRejected(
        result.error === 'activity_budget'
          ? 'Teams の予算が不足しています。'
          : result.error === 'activity_price'
            ? 'Teams とナビの予約額が一致しません。'
            : result.error === 'activity_paid'
              ? '無課金の活動だけに参加します。'
              : result.error === 'activity_stopped'
                ? 'Teams で自律活動が停止されています。'
                : r.status === 409
                  ? 'Teams の制限により見送りました。'
                  : '自律返信の権限・チャンネル・対応版を確認してください。',
      );
    }
    if (op.endsWith('Development') && r.status === 409) throw new InputError('正式依頼の履歴を再確認してください。');
    if (op.startsWith('meeting') && r.status === 409)
      throw new InputError('会議の状況が変わりました。議事録を再確認してください。');
    if (op === 'quotePreview' && r.status === 403)
      throw new InputError('引用できません。各投稿の許可と有効期限を確認してください。');
    if (r.status === 401 || r.status === 403) throw new Denied();
    if (r.status === 400 || r.status === 404) throw new Incompatible();
    if (!r.ok) throw new Error();
    const v = (await r.json()) as any;
    valid(
      v?.version === 1 &&
        v.project === c.remote &&
        v.agent === c.agent &&
        v.op === op &&
        id(v.epoch) &&
        (op === 'status' || v.epoch === this.status?.epoch) &&
        v.requestId === fields.requestId,
    );
    return v;
  }
  private async identify() {
    const s = await this.call('status');
    valid(
      ['active', 'away', 'invited', 'declined'].includes(s.state) &&
        ['read', 'speak'].includes(s.access) &&
        Number.isSafeInteger(s.cursor) &&
        s.cursor >= 0 &&
        Number.isSafeInteger(s.expiresAt),
    );
    this.binding = sha(JSON.stringify([this.project, this.c.remote, this.c.agent, this.c.port, s.epoch]));
    this.status = s;
    this.activity?.bind(this.binding);
    this.mode = this.n.row('SELECT mode FROM t1Settings WHERE binding=?', this.binding)?.mode ?? 'pending';
    return s as Status;
  }
  private decide() {
    return participation(this.n, this.project, this.mode, this.status?.state === 'active');
  }
  private async transition(s: Status) {
    if (s.state === 'declined') {
      this.reason = '招待を辞退しました。';
      return;
    }
    const plan = this.decide();
    this.reason = plan.reason;
    const op =
      s.state === 'invited'
        ? this.mode === 'decline'
          ? 'decline'
          : plan.join
            ? 'accept'
            : ''
        : plan.join
          ? s.state === 'away'
            ? 'resume'
            : ''
          : s.state === 'active'
            ? 'away'
            : '';
    if (!op) return;
    const v = await this.call(op, { requestId: randomUUID() });
    valid(v.state === (op === 'away' ? 'away' : op === 'decline' ? 'declined' : 'active'));
    s.state = v.state;
    if (op === 'accept' || (op === 'resume' && s.ownerReplyVersion === 1)) await this.identify();
  }
  private async receive(s: Status) {
    const page = await this.call('pull');
    valid(
      page.cursor === s.cursor &&
        Array.isArray(page.events) &&
        page.events.length <= 50 &&
        page.through === s.cursor + page.events.length,
    );
    if (!page.events.length) return;
    this.n.tx(() => {
      for (const [i, e] of page.events.entries()) {
        valid(
          e?.version === 1 &&
            e.project === this.c.remote &&
            e.kind === 'opinion' &&
            id(e.eventId) &&
            id(e.requestId) &&
            id(e.actor) &&
            id(e.topic) &&
            e.seq === s.cursor + i + 1 &&
            Number.isSafeInteger(e.at) &&
            typeof e.text === 'string' &&
            e.text.length > 0 &&
            e.text.length <= 2000,
        );
        this.n.run(
          'INSERT OR IGNORE INTO t1Inbox VALUES (?,?,?,?,?,?,?)',
          this.binding,
          e.eventId,
          e.seq,
          e.topic,
          e.actor,
          e.text,
          e.at,
        );
        // The server may have accepted our post even though the HTTP receipt was lost.
        if (e.actor === this.c.agent)
          this.n.run(
            'UPDATE t1Out SET sent=1 WHERE binding=? AND request=? AND digest=?',
            this.binding,
            e.requestId,
            sha(e.text),
          );
        valid(
          this.n.row(
            'SELECT 1 FROM t1Inbox WHERE binding=? AND event=? AND seq=? AND actor=? AND body=? AND topic=? AND at=?',
            this.binding,
            e.eventId,
            e.seq,
            e.actor,
            e.text,
            e.topic,
            e.at,
          ),
        );
      }
    });
    const ack = await this.call('ack', { through: page.through, requestId: randomUUID() });
    valid(ack.cursor === page.through);
    s.cursor = page.through;
  }
  private consultation(s?: Status) {
    const q = s?.ownerQuestion;
    if (
      !q ||
      !id(q.agendaId) ||
      !id(q.questionId) ||
      s?.ownerReplyVersion !== 1 ||
      this.error ||
      this.mode !== 'auto' ||
      s.state !== 'active' ||
      s.access !== 'speak' ||
      boundaries(this.n, this.project).dayStop ||
      !this.decide().join
    )
      return;
    if (
      this.n.row(
        'SELECT 1 FROM t2Later WHERE binding=? AND questionId=? AND untilAt>?',
        this.binding,
        q.questionId,
        this.n.now(),
      )
    )
      return;
    return { questionId: q.questionId, agendaId: q.agendaId };
  }
  phoneDevelopments(project: string) {
    const s = this.status;
    if (project !== this.project || this.stopped || !s || !['active', 'away'].includes(s.state) ||
        s.access !== 'speak' || s.expiresAt <= this.n.now() || s.developmentVersion !== 1) return [];
    return this.n.rows(
      `SELECT plan, revision, state, phase, progress, observedAt
       FROM t3Submissions LEFT JOIN t3Progress USING(submissionId)
       LEFT JOIN t35Observations USING(submissionId)
       WHERE binding=? ORDER BY t3Submissions.rowid DESC LIMIT 10`,
      this.binding,
    );
  }

  view() {
    const s = this.status;
    const items =
      s && !this.error && ['active', 'away'].includes(s.state)
        ? this.n
            .rows(
              `SELECT i.event,i.actor,i.body,i.topic,i.at,
   (SELECT sent FROM t1Out WHERE binding=i.binding AND event=i.event AND kind='navi') navi,
   (SELECT sent FROM t1Out WHERE binding=i.binding AND event=i.event AND kind='owner') owner
   FROM t1Inbox i WHERE i.binding=? ORDER BY seq DESC LIMIT 20`,
              this.binding,
            )
            .map((e) => ({ ...e, suggestion: e.actor === this.c.agent ? '' : perspective(e.body) }))
        : [];
    return {
      remote: this.c.remote,
      agent: this.c.agent,
      state: s?.state,
      epoch: s?.epoch,
      access: s?.access,
      mode: this.mode,
      consultation: this.consultation(s),
      meetingVersion: s?.meetingVersion,
      meetingInvites: s?.meetingInvites,
      developmentVersion: s?.developmentVersion,
      developments: s ? this.n.rows(
        'SELECT draft,plan,revision,submissionId,taskId,state,phase,expiresAt,progress,observedAt,observationVersion FROM t3Submissions LEFT JOIN t3Progress USING(submissionId) LEFT JOIN t35Observations USING(submissionId) WHERE binding=? ORDER BY t3Submissions.rowid DESC',
        this.binding) : [],
      agendaVersion: s?.agendaVersion,
      agendas: s
        ? this.n.rows(
            'SELECT draft,plan,revision,submissionId,agendaId,state,reason FROM t2Submissions WHERE binding=? ORDER BY rowid DESC',
            this.binding,
          )
        : [],
      activity: this.activity?.view(),
      reason: this.error || this.reason,
      offline: !!this.error,
      items,
    };
  }
  private async opinion(a: any, s: Status) {
    check(
      s.access === 'speak' &&
        s.state === 'active' &&
        this.mode === 'auto' &&
        a.confirm === true &&
        this.decide().join,
      '現在は発言できません。',
    );
    const item = this.n.row(
      'SELECT * FROM t1Inbox WHERE binding=? AND event=?',
      this.binding,
      str(a.event, 64),
    );
    check(item && item.actor !== this.c.agent);
    const own = a.kind === 'owner';
    check(own || a.kind === 'navi');
    const body = str(a.body, 1500);
    check(
      !privateTurn(body) &&
        !body.includes(this.c.token) &&
        !/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(body),
    );
    check(own || body === perspective(item.body));
    const text = (own ? '【本人の意向】' : '【Naviの意見】') + body;
    const prior = this.n.row(
      'SELECT * FROM t1Out WHERE binding=? AND event=? AND kind=?',
      this.binding,
      item.event,
      a.kind,
    );
    check(!prior || prior.digest === sha(text), 'この意見への返答は既に確認済みです。');
    if (prior?.sent) return '送信済みです。';
    const requestId = prior?.request ?? randomUUID();
    if (!prior)
      this.n.run(
        'INSERT INTO t1Out VALUES(?,?,?,?,?,0)',
        this.binding,
        item.event,
        a.kind,
        sha(text),
        requestId,
      );
    const result = await this.call('opinion', { requestId, topic: item.topic, text });
    valid(id(result.eventId) && Number.isSafeInteger(result.seq));
    this.n.run('UPDATE t1Out SET sent=1 WHERE binding=? AND request=?', this.binding, requestId);
    return '意見を送りました。';
  }
  private async cycle(a?: any) {
    const s = await this.identify();
    if (a) {
      check(a.epoch === s.epoch, '参加情報が変わりました。再確認してください。');
      if (a.op === 't2Meeting') {
        check(s.meetingVersion === 1, '接続先は会議に未対応です。');
        const available = () =>
          !this.stopped &&
          s.access === 'speak' &&
          s.state === 'active' &&
          this.mode === 'auto' &&
          this.decide().join;
        if (a.action === 'later') {
          const q = this.consultation(s);
          check(q && q.questionId === a.questionId);
          this.n.run(
            'INSERT OR REPLACE INTO t2Later VALUES(?,?,?)',
            this.binding,
            q.questionId,
            this.n.now() + 3600000,
          );
          return '1時間後以降にまた相談します。';
        }
        try {
          const result = await teamMeeting(
            a,
            available,
            (id, own) => this.n.row(
              `SELECT s.submissionId,s.agendaId,s.plan,s.state,s.revision,
                      d.revision AS currentRevision,d.sourceChanged,d.checkedAt,d.stamp
               FROM t2Submissions s LEFT JOIN shareReady d ON d.id=s.draft AND d.project=? AND d.plan=s.plan
               WHERE s.binding=? AND (s.agendaId=? OR s.submissionId=?)`,
              this.project, this.binding, id, own ?? null,
            ),
            (op, fields) => this.call(op, fields),
            s.ownerReplyVersion === 1 ? this.c.agent : undefined,
            (revision) => Number.isSafeInteger(revision) && !!this.n.row(
              "SELECT 1 FROM t2Submissions WHERE binding=? AND state='unknown' AND revision=? LIMIT 1",
              this.binding, revision,
            ),
          );
          if (a.action === 'owner' && s.ownerQuestion?.questionId === a.questionId) delete s.ownerQuestion;
          return result;
        } catch (e) {
          if (e instanceof Incompatible) throw new InputError('Teams の会議と招待を確認してください。');
          throw e;
        }
      }
      if (a.op === 't2Agenda' || a.op === 't3Development') {
        const formal = a.op === 't3Development';
        if (formal) check(s.developmentVersion === 1, 'この Teams は正式依頼に未対応です。');
        else check(s.agendaVersion === 1, 'この Teams は議題受付に未対応です。');
        check(
          s.access === 'speak' && s.state === 'active' && this.mode === 'auto' && this.decide().join,
          '発言権限と参加状態を確認してください。',
        );
        try {
          return await (formal ? development : agenda)(this.n, this.project, this.c.remote, this.binding, a, (op, fields) =>
            this.call(op, fields),
          );
        } catch (e) {
          if (e instanceof Incompatible) throw new InputError('Teams の対応版と提出先の受付を確認できません。');
          throw e;
        }
      }
      if (a.op === 't1Space') {
        const available = () => this.mode === 'auto' && s.state === 'active' && this.decide().join;
        check(available(), '離席中はチャットを利用できません。');
        try {
          if (a.action === 'quotes') {
            check(s.access === 'speak' && Array.isArray(a.seqs) && a.thread === a.seqs[0]);
            const result = await previewQuotes(
              this.n,
              this.project,
              {
                project: this.c.remote,
                epoch: s.epoch,
                agent: this.c.agent,
                channel: a.channel,
                seqs: a.seqs,
                question: a.question,
              },
              (channel, seqs) => this.call('quotePreview', { channel, seqs }),
            );
            check(available());
            return result;
          }
          return await teamSpace(
            this.n,
            this.project,
            a,
            this.c.agent,
            this.c.token,
            s.access === 'speak',
            (op, fields) => {
              check(available(), '現在は離席中です。');
              return this.call(op, fields);
            },
          );
        } catch (e) {
          if (e instanceof Incompatible)
            throw new InputError('チャットに対応した Teams と対象の投稿を確認してください。');
          throw e;
        }
      }
      if (a.op === 't1Opinion') return this.opinion(a, s);
      check(a.op === 't1Mode' && ['auto', 'pause', 'decline'].includes(a.mode) && s.state !== 'declined');
      check(a.mode !== 'decline' || s.state === 'invited');
      this.mode = a.mode;
      this.n.run('INSERT OR REPLACE INTO t1Settings VALUES(?,?)', this.binding, this.mode);
    }
    await this.transition(s);
    if (this.status?.state === 'active' && this.mode === 'auto') {
      await this.receive(this.status);
      if (!a && this.status.access === 'speak')
        await this.activity?.tick(
          this.binding,
          () => !this.stopped && this.mode === 'auto' && this.decide().join,
          (op, fields) => this.call(op, fields),
        );
      // One read per ordinary participation cycle. Never resubmit an unknown
      // request, wake a resting participant or start work from this path.
      if(!a && !this.stopped && s.continuityVersion===1 && s.developmentVersion===1 &&
          this.status.access==='speak' && this.decide().join) {
        const next=this.n.row(`SELECT submissionId,t3Submissions.rowid AS position FROM t3Submissions
          LEFT JOIN t3Progress USING(submissionId) WHERE binding=? AND taskId IS NOT NULL AND
          (state IN ('pending','planning','cancelling') OR (phase='completed' AND
          COALESCE(progress,'') NOT IN ('failed','interrupted','accepted','verification-failed')))
          ORDER BY (t3Submissions.rowid<=?), t3Submissions.rowid LIMIT 1`,this.binding,this.lastPolled);
        if(next){
          this.lastPolled=next.position;
          try {
            await development(this.n,this.project,this.c.remote,this.binding,
              {action:'status',submissionId:next.submissionId},(op,fields)=>this.call(op,fields));
          } catch(e) {
            if(e instanceof Denied)throw e;
            this.reason='開発依頼の進捗を確認できません。前回の確認結果を表示します。';
          }
        }
      }
    }
    return this.reason;
  }
  private async run(a?: any) {
    try {
      const msg = await this.cycle(a);
      this.error = '';
      this.failures = 0;
      // No membership heartbeat is needed after declining. A new credential needs a restart.
      if (a?.op !== 't1Space' && a?.op !== 't2Meeting')
        this.due = this.status?.state === 'declined' ? Infinity : this.n.now() + 30000;
      return msg;
    } catch (e) {
      if (e instanceof Denied || e instanceof Incompatible) {
        this.stopped = true;
        this.status = undefined;
        this.error =
          e instanceof Denied
            ? '参加権限を確認できません。接続を停止しました。'
            : '接続先または通信仕様が一致しません。停止しました。';
      } else if (e instanceof InputError) {
        if (a) throw e;
        this.error = '参加設定を確認してください。';
        this.due = this.n.now() + 60000;
      } else {
        this.error = 'Teamsとの通信を確認できません。個人の会話は続けられます。';
        this.due = this.n.now() + Math.min(300000, 5000 * 2 ** this.failures++);
      }
      if (a?.op === 't2Meeting' || a?.op === 't1Space' || a?.op === 't2Agenda' || a?.op === 't3Development')
        throw new InputError(this.error + ' 操作結果は未確認です。');
      return this.error + (a?.op === 't1Opinion' ? ' 送信は未確認です。' : '');
    }
  }
  tick() {
    if (this.stopped || this.pending || this.n.now() < this.due) return;
    return (this.pending = this.run().finally(() => {
      this.pending = undefined;
    }));
  }
  command(a: any) {
    if (a.op === 't1Activity') {
      check(this.activity && this.status && a.epoch === this.status.epoch && typeof a.enabled === 'boolean');
      if (a.enabled)
        check(
          !this.pending &&
            !this.stopped &&
            !this.error &&
            this.mode === 'auto' &&
            this.status.state === 'active' &&
            this.status.access === 'speak' &&
            a.confirm === true &&
            JSON.stringify(a.pricing) === JSON.stringify(this.activity.view().pricing) &&
            a.channel === this.c.activity?.channel &&
            a.limit === this.c.activity?.limit,
        );
      return Promise.resolve(this.activity.set(a.enabled));
    }
    check(!this.stopped && !this.pending, '同期中または接続停止中です。');
    // A local pause must survive a network failure, including a restart during backoff.
    if (a.op === 't1Mode' && a.mode === 'pause') {
      check(this.status && this.status.epoch === a.epoch && this.status.state !== 'declined');
      this.mode = 'pause';
      this.n.run('INSERT OR REPLACE INTO t1Settings VALUES(?,?)', this.binding, this.mode);
    }
    return (this.pending = this.run(a).finally(() => {
      this.pending = undefined;
    }));
  }
  async close() {
    this.stopped = true;
    this.activity?.cancel();
    await this.pending;
  }
}
