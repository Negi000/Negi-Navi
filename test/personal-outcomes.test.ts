import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Navi } from '../src/core.ts';
import { shareCommand } from '../src/sharing.ts';

const note = {
  confirm: true,
  personalOnly: true,
  decision: 'change',
  result: '反応が遅く感じた',
  reason: '信号待ちで気づけなかった',
};
function setup(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'personal-'));
  const path = join(dir, 'n.sqlite');
  let n = new Navi(path);
  t.after(() => {
    n.close();
    rmSync(dir, { recursive: true, force: true });
  });
  let i = 0;
  function start(project = 'A', remote = 'demo', goal = '歩数で表情を変える') {
    const left = n.capture(project, 'Gemini', '本人', '試作したい案' + ++i);
    const content = { kind: 'request', remote, goal, later: '実機', success: '変化に気づく' };
    n.command(project, { op: 'savePlan', left, title: '案', trial: '試す', ...content });
    const plan = n.board(project, '').plans[0].id;
    const run = (action: string, stamp: string | null = null, extra = {}) =>
      shareCommand(n, project, { action, stamp, plan, ...extra }) as any;
    const d = run('save', null, { content });
    const checked = run('review', d.stamp, { confirm: true });
    return { run, d, checked, left, content };
  }
  return {
    start,
    restart() {
      n.close();
      n = new Navi(path);
    },
    db: () => n,
  };
}

test('本人の明示許可が必要。共有項目、一覧、通常画面、タスクには転記しない', (t) => {
  const { start, db } = setup(t);
  const { run, checked, content } = start();
  for (const invalid of [
    { confirm: false },
    { personalOnly: false },
    { decision: 'approved' },
    { reason: '秘密鍵' },
    { result: '' },
  ])
    assert.throws(() => run('rememberOutcome', checked.stamp, { ...note, ...invalid }));
  const saved = run('rememberOutcome', checked.stamp, { ...note, report: '転記禁止' });
  assert.deepEqual(saved.content, content);
  assert.equal(saved.revision, checked.revision);
  assert.equal(saved.own.report, undefined);
  assert.equal(JSON.stringify(run('list')).includes(note.result), false);
  assert.equal(JSON.stringify(db().view('A')).includes(note.reason), false);
  assert.equal(db().taskList('A').length, 0);
});

test('再起動後も案件・宛先・話題を限定。訂正、古い画面からの操作、忘却', (t) => {
  const { start, restart } = setup(t);
  const a = start();
  const b = start('A', 'demo', '散歩を続けたい');
  const saved = a.run('rememberOutcome', a.checked.stamp, note);
  restart();
  assert.equal(b.run('open').recall.reason, note.reason);
  assert.equal(start('B').run('open').recall, null);
  assert.equal(start('A', 'elsewhere').run('open').recall, null);
  assert.equal(start('A', 'demo', '音声を読み上げる').run('open').recall, null);
  const updated = a.run('rememberOutcome', saved.stamp, {
    ...note,
    decision: 'drop',
    reason: '通知が多すぎた',
  });
  assert.equal(b.run('open').recall.reason, '通知が多すぎた');
  assert.equal(b.run('open').recall.decision, 'drop');
  assert.throws(() => a.run('forgetOutcome', saved.stamp, { confirm: true }));
  a.run('forgetOutcome', updated.stamp, { confirm: true });
  restart();
  assert.equal(b.run('open').recall, null);
});

test('元の版の変更・確認撤回・削除・着想削除で記録も消える', (t) => {
  const { start, db } = setup(t);
  for (const action of ['save', 'revoke', 'delete', 'dropIdea']) {
    const { run, checked, content, left } = start();
    const saved = run('rememberOutcome', checked.stamp, note);
    if (action === 'dropIdea') db().command('A', { op: action, id: left });
    else run(action, saved.stamp, { confirm: true, content: { ...content, goal: '別の目的' } });
    assert.equal(db().row('SELECT count(*) c FROM personalOutcomes').c, 0);
    assert.throws(() => run('rememberOutcome', saved.stamp, note));
  }
});
