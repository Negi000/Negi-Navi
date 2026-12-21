import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Navi } from '../src/core.ts';
import { conversationContext } from '../src/conversation-context.ts';

function setup(t: TestContext) {
  const folder = mkdtempSync(join(tmpdir(), 'navi-links-'));
  const file = join(folder, 'test.sqlite');
  const p = '読書';
  const sent: any[] = [];
  const open = () => new Navi(file, Date.now, async (r) => {
    sent.push(JSON.parse(r.input).history);
    return '考えてみよう。';
  });
  let n = open();
  t.after(() => { n.close(); rmSync(folder, { recursive: true, force: true }); });
  const add = (text: string, project = p, mode = 'auto-api') =>
    Number(n.run('INSERT INTO turns(project,user,answer,at,mode) VALUES(?,?,?,?,?)',
      project, text, '以前の答え', n.now(), mode).lastInsertRowid);
  const version = () => n.row('SELECT revision FROM settings').revision;
  const edit = (prior: number, successor?: number, action = 'replace', extra = {}) =>
    n.command(p, { op: 'reviseTurn', prior, successor, action, version: version(), confirm: true, ...extra });
  const recall = async () => (await n.chat(p, '前の会話：朗読会')).answer;
  const preview = () => conversationContext(n, p, 'auto-api', '朗読会の会場は？');
  return { p, get n() { return n; }, add, sent, version, edit, recall, preview,
    restart() { n.close(); n = open(); } };
}

test('local lookup follows explicit revisions over topic changes and restart; withdrawal wins', async t => {
  const f = setup(t);
  const a = f.add('朗読会の会場は北館');
  f.add('表紙は緑');
  const b = f.add('訂正、南館にします');
  const c = f.add('西館に決め直した');
  f.n.run('UPDATE turns SET at=at-86400000');
  assert.match(await f.recall(), /北館/);
  const snapshot = f.preview();
  f.edit(a, b);
  assert.throws(snapshot.verify);
  assert.match(await f.recall(), /南館/);
  f.edit(b, c);
  f.restart();
  const text = await f.recall();
  assert.match(text, /西館/);
  assert.doesNotMatch(text, /北館|南館|表紙/);
  assert.throws(() => f.edit(a, b, 'unlink'));
  f.edit(b, c, 'unlink');
  assert.match(await f.recall(), /南館/);
  f.edit(b, undefined, 'withdraw');
  f.restart();
  assert.doesNotMatch(await f.recall(), /北館|南館/);
  assert.deepEqual(f.preview().history, []);
  f.n.command(f.p, { op: 'clear' });
  assert.equal(f.n.rows('SELECT * FROM turnRevisions').length, 0);
  assert.deepEqual(f.sent, []);
});

test('reject stale, unconfirmed, hidden, cross-scope, cyclic and competing edits', t => {
  const f = setup(t);
  const a = f.add('A'), b = f.add('B'), c = f.add('C');
  const old = f.version();
  for (const x of [a, f.add('D','別'), f.add('E', f.p, 'api'), f.add('F', f.p, 'phone-0-auto-api')])
    assert.throws(() => f.edit(a, x));
  assert.throws(() => f.edit(a, b, 'replace', {confirm: false}));
  f.edit(a, b);
  assert.throws(() => f.edit(b, c, 'replace', { version: old }));
  assert.throws(() => f.edit(a, c));
  assert.throws(() => f.edit(b, a));
  f.n.run('UPDATE turns SET archived=1 WHERE id=?', b);
  assert.throws(() => f.edit(a, b, 'unlink'));
  f.n.command(f.p, {op: 'pauseLearning'});
  assert.throws(() => f.edit(c, undefined, 'withdraw'));
});

test('losing a middle correction cannot revive the old claim', async t => {
  const f = setup(t);
  const a = f.add('朗読会の会場は北館'), b = f.add('南館'), c = f.add('西館');
  f.edit(a,b);
  f.edit(b,c);
  f.n.run('UPDATE turns SET archived=1 WHERE id=?', b);
  assert.doesNotMatch(await f.recall(), /北館|南館|西館/);
  f.n.run('DELETE FROM turns WHERE id=?', b);
  assert.doesNotMatch(await f.recall(), /北館|南館|西館/);
  assert.throws(() => f.edit(a,c));
  assert.deepEqual(f.preview().history, []);
});

test('linked turns stay out of automatic, manual and preview history', async t => {
  const f = setup(t);
  for (const mode of ['auto-api','api']) {
    const a = f.add('朗読会は北館', f.p, mode);
    const b = f.add('南館に訂正', f.p, mode);
    f.edit(a,b);
    assert.deepEqual(conversationContext(f.n,f.p,mode,'朗読会の会場は？').history, []);
    await f.n.chat(f.p,'朗読会の会場について設計を比較して',true,false,false,mode==='api'?undefined:{});
  }
  assert.deepEqual(f.sent,[[],[]]);
});
