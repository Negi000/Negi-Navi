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
