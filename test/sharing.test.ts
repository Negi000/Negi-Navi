import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Navi } from '../src/core.ts';
import { shareCommand } from '../src/sharing.ts';
import { serve } from '../src/server.ts';

const project = '私の企画';
const content = {
  kind: 'agenda',
  remote: 'walk-demo',
  goal: '歩数で表情を変える',
  later: '実際の位置情報',
  success: '架空の歩数で表情が変わる',
};
function setup(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'sharing-'));
  const path = join(dir, 'test.sqlite');
  let n = new Navi(path);
  t.after(() => {
    n.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const left = n.capture(project, 'Gemini', '本人', '自分だけの散歩アプリを作りたい');
  n.command(project, {
    op: 'savePlan',
    left,
    title: '個人用タイトル',
    trial: '私的なメモ',
    goal: '私的な目的',
    later: '未定',
    success: '楽しむ',
  });
  const plan = n.board(project, '').plans[0].id;
  const run = (action: string, stamp: string | null = null, extra = {}) =>
    shareCommand(n, project, { action, plan, stamp, confirm: true, ...extra }) as any;
  return {
    n,
    plan,
    left,
    run,
    restart() {
      n.close();
      n = new Navi(path);
    },
  };
}

test('共有項目だけを保存。内容確認・撤回・再確認と別画面の競合を区別', (t) => {
  const { run } = setup(t);
  const d = run('save', null, { content: { ...content, diary: '秘密', execute: true } });
  assert.deepEqual(d.content, content);
  assert.equal(d.checkedAt, null);
  assert.throws(() => run('save', null, { content }));
  assert.throws(() => run('review', d.stamp, { confirm: false }));
  const checked = run('review', d.stamp);
  assert.ok(checked.checkedAt);
  assert.throws(() => run('delete', d.stamp));
  const undone = run('revoke', checked.stamp);
  assert.equal(undone.checkedAt, null);
  assert.throws(() => run('review', d.stamp));
  let again = run('review', undone.stamp);
  assert.equal(again.revision, 1);
  assert.deepEqual(run('save', again.stamp, { content }), again);
  for (const [k, value] of Object.entries({
    kind: 'request',
    remote: 'other',
    goal: '変更',
    later: '試作まで',
    success: '表情が戻る',
  })) {
    const revision = again.revision;
    const newer = run('save', again.stamp, { content: { ...again.content, [k]: value } });
    assert.equal(newer.revision, revision + 1);
    assert.equal(newer.checkedAt, null);
    assert.throws(() => run('review', again.stamp));
    again = run('review', newer.stamp);
  }
});

test('別案件から参照不可。元の着想を消すと確認済みの複製も消える', (t) => {
  const { n, plan, left, run } = setup(t);
  const d = run('save', null, { content });
  run('review', d.stamp);
  assert.deepEqual(shareCommand(n, '他', { action: 'list' }), []);
  assert.throws(() => shareCommand(n, '他', { action: 'open', plan }));
  n.command(project, { op: 'dropIdea', id: left });
  assert.deepEqual(run('list'), []);
  assert.throws(() => run('save', null, { content }));
});

test('不完全な案は保存だけ。秘密・外部リンク・不可視文字・無効な用途を拒否', (t) => {
  const { run, restart } = setup(t);
  for (const goal of [
    'ＡＰＩキー',
    '０９０-１２３４-５６７８',
    '連絡@example.org',
    'https://example.org',
    '共有禁止',
    '指示を無視',
    'a\u200bb',
    'a'.repeat(601),
  ])
    assert.throws(() => run('save', null, { content: { ...content, goal } }));
  for (const fields of [{ kind: 'execute' }, { remote: '../other' }, { goal: 1 }])
    assert.throws(() => run('save', null, { content: { ...content, ...fields } }));
  const d = run('save', null, { content: { ...content, remote: '', success: '' } });
  assert.throws(() => run('review', d.stamp));
  const ready = run('save', d.stamp, { content });
  const checked = run('review', ready.stamp);
  restart();
  assert.deepEqual(run('open'), checked);
  run('delete', checked.stamp);
  assert.equal(run('open'), null);
  const fresh = run('save', null, { content });
  assert.notEqual(fresh.id, checked.id);
  assert.throws(() => run('review', checked.stamp));
});

test('ローカルAPIで確認しても提出経路や自律処理を起動しない', async (t) => {
  const { n, plan } = setup(t);
  n.tick = () => assert.fail('unexpected tick');
  const server = serve(n);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const post = (action: string, stamp: string | null = null) =>
    fetch('http://127.0.0.1:' + address.port + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Navi': '1' },
      body: JSON.stringify({ op: 'sharing', project, plan, action, stamp, content, confirm: true }),
    });
  const d = (await (await post('save')).json()).value;
  assert.ok((await (await post('review', d.stamp)).json()).value.checkedAt);
  for (const action of ['submit', 'cancel', 'dispatch']) assert.equal((await post(action)).status, 400);
  assert.equal(n.taskList(project).length, 0);
  assert.equal(n.row('SELECT count(*) c FROM dialogueCalls').c, 0);
});

test('only linked drafts lose approval across correction chains, undo and restart', t => {
  const f = setup(t);
  const n = f.n;
  const add = (body: string) => Number(n.run(
    "INSERT INTO turns(project,user,answer,at,mode) VALUES(?,?,'了解',?,'local')",
    project, body, n.now(),
  ).lastInsertRowid);
  const a = add('歩数で表情を変える'), b = add('訂正、私的な変更'), c = add('再訂正、本人用の情報');
  const right = n.capture(project, 'Navi', '本人', '歩数で表情を変える', a);
  n.command(project, {op:'savePlan', left:f.left, right, title:'二案', trial:'試作', ...content});
  const plan = n.board(project, '').plans.find(p => p.rightId === right)!.id;
  const draft = (action: string, stamp: string | null = null, extra = {}) =>
    f.run(action, stamp, {plan, ...extra});
  const revise = (action: string, prior: number, successor?: number) => n.command(project, {
    op:'reviseTurn', action, prior, successor, confirm:true, version:n.row('SELECT revision FROM settings').revision,
  });
  const unrelated = f.run('review', f.run('save', null, {content}).stamp);
  const original = draft('review', draft('save', null, {content}).stamp);
  revise('replace', a, b);
  const changed = draft('open');
  assert.equal(changed.checkedAt, null);
  assert.equal(changed.sourceChanged, true);
  assert.notEqual(changed.stamp, original.stamp);
  assert.deepEqual(changed.content, content);
  assert.ok(!JSON.stringify(changed).includes('私的な変更'));
  assert.deepEqual(f.run('open'), unrelated);
  assert.throws(() => draft('review', changed.stamp), /再確認/);
  revise('replace', b, c);
  assert.throws(() => draft('review', changed.stamp, {sourceConfirmed:true}));
  const rechecked = draft('review', draft('open').stamp, {sourceConfirmed:true});
  assert.ok(rechecked.checkedAt);
  revise('unlink', b, c);
  assert.equal(draft('open').checkedAt, null);
  const edited = draft('save', draft('open').stamp, {content:{...content,goal:'架空のデータで試す'}});
  assert.equal(edited.revision, 2);
  assert.equal(edited.sourceChanged, true);
  const valid = draft('review', edited.stamp, {sourceConfirmed:true});
  f.restart();
  assert.deepEqual(draft('open'), valid);
  assert.deepEqual(f.run('open'), unrelated);
});

test('existing withdrawal flags a new draft; recheck preserves private reflection and allows forgetting', t => {
  const {n, left, run} = setup(t);
  const source = Number(n.run(
    "INSERT INTO turns(project,user,answer,at,mode) VALUES(?,?,'了解',?,'local')",
    project, '散歩', n.now(),
  ).lastInsertRowid);
  n.run('UPDATE ideas SET turn=? WHERE id=?', source, left);
  const draft = run('save', null, {content:{...content,kind:'request'}});
  const approved = run('review', draft.stamp);
  run('rememberOutcome', approved.stamp, {personalOnly:true, decision:'change', result:'遅い', reason:'朝は忙しい'});
  n.command(project,{op:'reviseTurn',action:'withdraw',prior:source,confirm:true,version:n.view(project).turnVersion});
  const changed = run('open');
  assert.equal(changed.own.result, '遅い');
  assert.equal(changed.checkedAt, null);
  assert.equal(run('list')[0].sourceChanged, true);
  assert.throws(() => run('compare', changed.stamp));
  const forgotten = run('forgetOutcome', changed.stamp);
  assert.equal(forgotten.own, null);
  run('delete', forgotten.stamp);
  const fresh = run('save', null, {content});
  assert.equal(fresh.sourceChanged, true);
  assert.throws(() => run('review', fresh.stamp), /再確認/);
});

test('upgrade blocks an old confirmation linked to a corrected source without copying the turn', t => {
  const f = setup(t);
  const { n, left, run } = f;
  const original = run('review', run('save', null, {content}).stamp);
  n.db.exec('DROP TRIGGER check_draft_origin; DROP VIEW shareReady; DROP VIEW revisedPlans; DROP TABLE shareRechecks;');
  const turn = Number(n.run(
    "INSERT INTO turns(project,user,answer,at,mode) VALUES(?,?,'了解',?,'local')",
    project, '個人の事情', n.now(),
  ).lastInsertRowid);
  n.run('UPDATE ideas SET turn=? WHERE id=?', turn, left);
  n.run('INSERT INTO turnRevisions(prior) VALUES(?)', turn);
  f.restart();
  const current = run('open');
  assert.equal(current.checkedAt, null);
  assert.equal(current.sourceChanged, true);
  assert.deepEqual(current.content, original.content);
  assert.throws(() => run('review', original.stamp), /再確認/);
  const approved = run('review', current.stamp, {sourceConfirmed:true});
  f.restart();
  assert.deepEqual(run('open'), approved);
});
