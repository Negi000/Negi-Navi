import test from 'node:test';
import assert from 'node:assert/strict';
import { assessOutcome } from '../src/outcome.ts';
import { Navi } from '../src/core.ts';
import { shareCommand } from '../src/sharing.ts';

const intent = {
  goal: '歩数で表情を変える',
  success: '1000歩で笑顔になる。0歩で表情が戻る。',
  later: '位置情報の取得',
};
const conditions = (body: string) => assessOutcome(intent, body).rows.filter((r) => r.section === 'success');

test('進んだ点と失敗の切り分け、出典、次の確認', () => {
  const r = assessOutcome(
    intent,
    '１，０００歩で笑顔になった。0歩で表情が戻らない。位置情報は取得していない。',
  );
  assert.match(r.summary, /笑顔になった/);
  assert.match(r.question, /0歩で表情が戻る/);
  assert.equal(r.rows.at(-1)?.state, 'mention');
  assert.deepEqual(r.rows[2].quotes, ['0歩で表情が戻らない']);
  assert.equal(r.rows[2].state, 'problem');
});

test('数値の取り違え、完了宣言、予定、相反する申告を成功扱いしない', () => {
  assert.equal(conditions('1000歩で表情のテスト成功。')[1].state, 'missing');
  assert.equal(conditions('独立検証済み。すべて完了。')[0].state, 'missing');
  assert.equal(conditions('1000歩で笑顔になるか未検証。')[0].state, 'missing');
  assert.equal(conditions('1000歩で笑顔になるテストに成功。1000歩の笑顔テストが失敗。')[0].state, 'conflict');
  assert.equal(conditions('1000歩で笑顔になるテストは成功予定。')[0].state, 'missing');
});

test('対象外への踏み込みを優先して質問する', () => {
  const r = assessOutcome(intent, '位置情報を取得した。0歩で表情が戻らない。');
  assert.match(r.question, /位置情報の取得/);
  assert.equal(r.rows.at(-1)?.state, 'scope');
});

test('単一の閾値は単位と境界を比較し、異なる測定値は保留する', () => {
  const check = (goal: string, body: string) =>
    assessOutcome({ ...intent, success: goal }, body).rows[1].state;
  assert.equal(check('起動時間は2秒以内', '起動時間は1.5秒だった。'), 'reported');
  assert.equal(check('起動時間は2秒未満', '起動時間は2秒だった。'), 'limit');
  assert.equal(check('起動時間は2秒以内', '起動時間は3秒だった。起動時間は1秒だった。'), 'conflict');
  assert.equal(check('起動時間は2秒以内', '起動時間は3分だった。'), 'missing');
  assert.equal(check('起動時間は2秒以内', '起動時間は3秒の予定。'), 'missing');
});

test('確認した依頼版と同一案件の最新報告に限定。手入力は保存せず、判定の副作用なし', (t) => {
  const n = new Navi(':memory:');
  t.after(() => n.close());
  const left = n.capture('A', 'Gemini', '本人', '歩数で遊びたい');
  n.command('A', { op: 'savePlan', left, title: '歩数', trial: '試す', ...intent });
  const plan = n.board('A', '').plans[0].id;
  const run = (action: string, stamp: string | null, fields = {}) =>
    shareCommand(n, 'A', { action, plan, stamp, ...fields }) as any;
  const content = { ...intent, kind: 'request', remote: 'demo' };
  const draft = run('save', null, { content });
  const input = { source: 'manual', body: '貼り付け専用のテスト' };
  assert.throws(() => run('compare', draft.stamp, input));
  const v = run('review', draft.stamp, { confirm: true });
  const compare = (fields: object) => run('compare', v.stamp, fields);
  for (const [id, p] of [
    [1, 'A'],
    [2, 'B'],
  ] as const) {
    n.run('INSERT INTO tasks(id,project,body) VALUES(?,?,?)', id, p, '依頼');
    n.run('INSERT INTO tracking(task) VALUES(?)', id);
    n.run("INSERT INTO reports(id,task,stage,body) VALUES(?,?,'done','1000歩で笑顔になった')", id, id);
  }
  const count = () => n.row('SELECT total_changes() AS changes').changes;
  const before = count();
  assert.equal(compare(input).body, input.body);
  assert.throws(() => compare({ ...input, body: '秘密鍵' }));
  const args = { source: 'report', task: 1, report: 1, body: '偽の結果' };
  assert.equal(compare(args).body, '1000歩で笑顔になった');
  assert.throws(() => compare({ ...args, task: 2, report: 2 }));
  assert.throws(() => compare({ ...args, report: 2 }));
  assert.equal(count(), before);
  n.run("INSERT INTO reports(id,task,stage,body) VALUES(3,1,'blocked','修正が必要')");
  assert.throws(() => compare(args));
  assert.match(compare({ ...args, report: 3 }).summary, /止まって/);
  const next = run('save', v.stamp, { content: { ...content, kind: 'agenda' } });
  assert.throws(() => compare(input));
  const agenda = run('review', next.stamp, { confirm: true });
  assert.throws(() => run('compare', agenda.stamp, input));
});

test('本人向けの口調は根拠や比較の優先順を変えない', () => {
  const body = '1000歩で笑顔になった。0歩で表情が戻らない。';
  const polite = assessOutcome(intent, body);
  const casual = assessOutcome(intent, body, false, { first: '僕', tone: 'casual' });
  assert.deepEqual(casual.rows, polite.rows);
  assert.match(casual.summary, /僕が気になる/);
  assert.match(casual.summary, /0歩で表情が戻らない/);
  assert.equal(casual.question, polite.question);
});
