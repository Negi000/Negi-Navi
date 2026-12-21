import { createHash, randomBytes } from 'node:crypto';
import { openSync, closeSync, readSync, statSync, fstatSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import type { Navi } from './core.ts';
import { check } from './domain.ts';
import { privateTurn } from './learning.ts';

export const labels = {
  working: '作業中の報告',
  ask: '相談が届いています',
  review: '確認待ち',
  done: '完了報告あり',
  blocked: '行き詰まり',
};
type Stage = keyof typeof labels;
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const marker = /^\[NAVI ([a-f0-9]{24}) (working|ask|review|blocked|done)\] (.{1,500})$/u;
const ttl = 7 * 86400000;

export function timeline(n: Pick<Navi, 'rows'>, task: number) {
  return n
    .rows(
      `SELECT r.id,r.stage,r.body,r.at,a.body answer,a.status FROM reports r
 LEFT JOIN replies a ON a.report=r.id WHERE r.task=? ORDER BY r.id DESC LIMIT 10`,
      task,
    )
    .map((r) => ({ ...r, label: labels[r.stage as Stage] }));
}

function cancel(n: Navi, task: number) {
  n.run(
    "UPDATE events SET status='cancelled' WHERE origin=? AND status IN ('pending','unread')",
    'report-' + task,
  );
}

export class Progress {
  n: Navi;
  project: string;
  target: string;
  file: string;
  source: string;
  health = '確認中';
  private files = new Map<string, { offset: number; skip: boolean }>();
  constructor(n: Navi, project: string, target: string, file: string, port = 8787) {
    check(isAbsolute(file) && target, '追跡にはTeamsのチャットログ絶対パスと宛先が必要です。');
    this.n = n;
    this.project = project;
    this.target = target;
    this.file = file;
    // Preserve existing tracking IDs on the default port. Never route an old reply to another server.
    this.source = hash(port === 8787 ? file : JSON.stringify([file, port]));
  }
  start(task: number, body: string) {
    const key = randomBytes(12).toString('hex');
    const message =
      '[NAVI ' +
      key +
      ']\n' +
      body +
      '\n\n進捗はチャットの独立した1行で報告してください。書式は [NAVI ' +
      key +
      ' 状態] 要約 。状態を working（着手）、ask（要相談）、blocked（停止）、review（要確認）、done（完了）のいずれかに置換。要約は日本語500字以内、秘密情報なし。相談時は選択肢と判断材料、完了時はテスト結果も含めてください。';
    this.n.run(
      'INSERT INTO tracking(task,code,source,digest) VALUES(?,?,?,?)',
      task,
      key,
      this.source,
      hash(message),
    );
    return message;
  }
  private row(code: string) {
    return this.n.row(
      `SELECT x.*,t.at FROM tracking x JOIN tasks t ON t.id=x.task JOIN dispatch d ON d.task=t.id
 WHERE x.code=? AND x.source=? AND t.closed=0 AND t.project=? AND d.destination=? AND d.status!='rejected'`,
      code,
      this.source,
      this.project,
      this.target,
    );
  }
  private parse(line: string) {
    if (!line.includes('[NAVI ')) return;
    let env;
    try {
      env = JSON.parse(line);
    } catch {
      return;
    }
    const { event: e, seq, ts } = env ?? {};
    if (
      !Number.isSafeInteger(seq) ||
      seq < 1 ||
      !Number.isSafeInteger(ts) ||
      ts > this.n.now() + 5000 ||
      typeof e?.text !== 'string'
    )
      return;
    if (e.kind === 'inbound' && e.from === 'Negi-Navi') {
      const code = e.text.match(/^\[NAVI ([a-f0-9]{24})\]\n/)?.[1];
      if (!code) return;
      const t = this.row(code);
      if (t && !t.seq && ts >= t.at && hash(e.text) === t.digest)
        this.n.run('UPDATE tracking SET seq=?,stamp=? WHERE task=?', seq, ts, t.task);
      return;
    }
    if (e.kind !== 'text' || e.partial !== false) return;
    for (const raw of e.text.split('\n')) {
      const match = marker.exec(raw.trim());
      if (!match) continue;
      const [, code, status, summary] = match;
      const body = summary.trim(),
        stage = status as Stage;
      if (
        !body ||
        body.includes('[NAVI ') ||
        privateTurn(body) ||
        /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(body)
      )
        continue;
      const t = this.row(code);
      if (!t?.seq || seq <= t.seq || ts < t.stamp) continue;
      const n = this.n;
      const prior = n.row('SELECT * FROM reports WHERE task=? ORDER BY id DESC LIMIT 1', t.task);
      if (prior?.stage === 'done') continue;
      n.run('UPDATE tracking SET seq=?,stamp=? WHERE task=?', seq, ts, t.task);
      if (prior?.body === body && prior.stage === stage) continue;
      n.run('INSERT INTO reports(task,stage,body,at,seq) VALUES(?,?,?,?,?)', t.task, stage, body, ts, seq);
      cancel(n, t.task);
      if (stage !== 'working' && ts + ttl > n.now()) {
        n.run(
          'INSERT INTO events(project,origin,body,due,expires) VALUES(?,?,?,?,?)',
          this.project,
          'report-' + t.task,
          '依頼 #' + t.task + '　' + labels[stage],
          n.now(),
          ts + ttl,
        );
      }
    }
  }
  // ChatLog rotates to .1. Never advance past an unfinished JSON record.
  private read(path: string) {
    const st = statSync(path, { throwIfNoEntry: false });
    if (!st) return false;
    check(st.isFile());
    const fd = openSync(path, 'r');
    try {
      const f = fstatSync(fd);
      check(f.isFile());
      const key = f.dev + '-' + f.ino;
      let cursor = this.files.get(key);
      if (!cursor || cursor.offset > f.size) cursor = { offset: 0, skip: false };
      if (cursor.offset === f.size) return true;
      const buffer = Buffer.allocUnsafe(Math.min(1024 * 1024, f.size - cursor.offset));
      const bytes = readSync(fd, buffer, 0, buffer.length, cursor.offset);
      const end = buffer.subarray(0, bytes).lastIndexOf(10);
      if (bytes === 0) return false;
      if (end < 0) {
        if (bytes === 1024 * 1024) this.files.set(key, { offset: cursor.offset + bytes, skip: true });
        return bytes < 1024 * 1024;
      }
      const start = cursor.skip ? buffer.indexOf(10) + 1 : 0;
      const lines = buffer.toString('utf8', start, end + 1).split('\n');
      this.n.tx(() => {
        for (const line of lines) this.parse(line);
      });
      this.files.set(key, { offset: cursor.offset + end + 1, skip: false });
      return bytes + cursor.offset >= f.size;
    } finally {
      closeSync(fd);
    }
  }
  scan() {
    try {
      if (this.files.size > 6) this.files.clear();
      if (statSync(this.file + '.1', { throwIfNoEntry: false }) && !this.read(this.file + '.1'))
        return (this.health = '同期中');
      if (!statSync(this.file, { throwIfNoEntry: false })) return (this.health = 'ログ待ち');
      return (this.health = this.read(this.file) ? '監視中' : '同期中');
    } catch {
      return (this.health = 'ログ読取エラー');
    }
  }
  question(report: number) {
    check(this.scan() === '監視中', 'Teamsの同期を確認してください。');
    const r = this.n.row(
      'SELECT r.*,x.code FROM reports r JOIN tracking x ON r.task=x.task WHERE r.id=?',
      report,
    );
    const t = r && this.row(r.code);
    check(
      t &&
        ['ask', 'blocked', 'review'].includes(r.stage) &&
        r.at + ttl > this.n.now() &&
        !this.n.row('SELECT 1 FROM reports WHERE task=? AND id>?', t.task, report) &&
        !this.n.row('SELECT 1 FROM replies WHERE report=?', report),
      'この相談は更新済み、回答済み、または期限切れです。',
    );
    return r;
  }
  answer(r: any, body: string) {
    this.n.run("INSERT INTO replies(report,body,status) VALUES(?,?,'unknown')", r.id, body);
    cancel(this.n, r.task);
    return (
      '[NAVI ' +
      r.code +
      '] 報告 #' +
      r.seq +
      ' への回答\n' +
      body +
      '\n引き続き同じ識別子と書式で報告してください。'
    );
  }
  private latestAnswer(task: number) {
    return this.n.row(
      "SELECT a.body FROM replies a JOIN reports r ON a.report=r.id WHERE r.task=? AND a.status='accepted' ORDER BY r.id DESC LIMIT 1",
      task,
    )?.body as string | undefined;
  }
  context(report: number) {
    const r = this.question(report);
    const task = this.n.row('SELECT body FROM tasks WHERE id=?', r.task);
    const last = this.latestAnswer(r.task);
    return {
      request: last ?? task.body,
      report: r.body,
      stage: r.stage,
      ...(last ? { source: '本人の最新の回答' } : {}),
    };
  }
  advice(report: number) {
    const r = this.question(report);
    const task = this.n.row('SELECT body FROM tasks WHERE id=?', r.task);
    const p = this.project;
    const polite = this.n.effective(p).tone === 'polite';
    const last = this.latestAnswer(r.task);
    if (last)
      return (
        'この依頼で最後に伝えた回答は「' +
        last +
        '」。' +
        (polite
          ? 'この方針で進めてよいか、今回の相談と照らし合わせましょう。'
          : 'まずはこの方針と今回の相談を照らし合わせよう。')
      );
    const goal = task.body
      .split('\n')
      .find((x: string) => x.startsWith('確認条件　'))
      ?.slice(5);
    const rule = this.n.match(p, r.body + ' ' + task.body)[0];
    const pref = this.n.learning(p)
      ? this.n.search(p, r.body).find((m) => m.kind === '好み' && !privateTurn(m.value))
      : null;
    const notes: string[] = task.body
      .split('\n')
      .filter((line: string) => line.startsWith('相談メモ（要確認）　'))
      .map((line: string) => line.split('　').slice(1).join('　'));
    const prior = notes.reverse().find((text) => {
      const point = text.split(/だけ|のみ|にして|を使|にしたい/)[0].trim();
      return (point.length >= 2 || /^[一-龯]$/.test(point)) && r.body.includes(point);
    });
    const focus =
      r.stage === 'blocked'
        ? '原因を切り分けるため、再現手順と最初のエラーを確認'
        : r.stage === 'review'
          ? '変更前と変更後を同じ条件で比較'
          : '後から戻せる小さな案を先に試作';
    const direction = prior
      ? '依頼のときに「' +
        prior +
        '」と話していたので、' +
        (polite ? 'まずはその範囲で試すのがおすすめです。' : 'まずはその範囲で試すのがよさそう。')
      : '';
    return [
      direction,
      pref && !prior ? '以前の好み「' + pref.value + '」も判断材料になりそう。' : '',
      goal ? '今回の確認条件は「' + goal.replace(/。$/, '') + '」。' : '',
      focus + (polite ? 'してみませんか？' : 'してみない？'),
      rule ? '前に決めた確認手順　' + rule.body : '',
    ]
      .filter(Boolean)
      .join('\n');
  }
}
