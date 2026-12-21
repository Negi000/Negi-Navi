import { revisionResults } from '../src/turn-revisions.ts';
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

test('PC lookup pages reach old homonyms, follow corrections and allow undo after reload', async t => {
  const f = setup(t);
  const old = f.add('朗読会 春の部は北館');
  for (let i = 1; i <= 9; i++) f.add('朗読会 別の回 ' + i);
  const hidden = f.add('朗読会 非公開');
  f.n.run('UPDATE turns SET archived=1 WHERE id=?', hidden);
  f.add('朗読会 別件', '別');
  f.add('朗読会 スマホ', f.p, 'phone-0-local');
  for (let i = 0; i < 60; i++) f.add('休憩');
  const next = f.add('南館で開催');
  const lookupId = (await f.n.chat(f.p, '前の会話：朗読会')).id;
  const list = (page: number) => revisionResults(f.n, f.p, lookupId, page);
  assert.equal(list(0).total, 10);
  assert.equal(list(0).more, true);
  assert.equal(list(1).more, false);
  const original = list(1).items[1];
  assert.equal(original.id, old);
  assert.ok(!('answer' in original));
  const current = f.n.row('SELECT * FROM turns WHERE id=?', next);
  const search = {lookupId, page: 1, hit: old, original, next: current};
  assert.throws(() => f.edit(old, next, 'replace', {search: {...search, page: 0}}));
  f.edit(old, next, 'replace', {search});
  f.restart();
  const hit = list(0).items[0];
  assert.equal(hit.id, next);
  assert.equal(hit.previous.id, old);
  assert.equal(list(1).items.some(t => t.id === old), false);
  assert.match(await f.recall(), /南館/);
  f.edit(old, next, 'unlink', { search: {lookupId, page: 0, hit: next, original: hit.previous, next: hit} });
  f.edit(old, undefined, 'withdraw', {search});
  assert.equal(list(0).total, 9);
  assert.deepEqual(f.sent, []);
});

test('search revalidates scope, both texts and the 500-turn boundary at confirmation', async t => {
  const f = setup(t);
  const old = f.add('朗読会の会場は北館');
  for (let i = 0; i < 498; i++) f.add('無関係');
  const next = f.add('南館に変更');
  const lookupId = (await f.n.chat(f.p, '前の会話:朗読会')).id;
  const list = () => revisionResults(f.n, f.p, lookupId, 0);
  assert.throws(() => revisionResults(f.n, '別', lookupId, 0));
  assert.throws(() => revisionResults(f.n, f.p, next, 0));
  assert.throws(() => revisionResults(f.n, f.p, lookupId, -1));
  const search = {lookupId, page: 0, hit: old, original: list().items[0],
    next: f.n.row('SELECT * FROM turns WHERE id=?', next)};
  assert.equal(search.original.id, old);
  const apply = () => f.edit(old, next, 'replace', {search});
  f.n.run("UPDATE turns SET user='西館に変更' WHERE id=?", next);
  assert.throws(apply);
  f.n.run("UPDATE turns SET user='南館に変更' WHERE id=?", next);
  f.n.run("UPDATE turns SET user='朗読会の会場は東館' WHERE id=?", old);
  assert.throws(apply);
  f.n.run("UPDATE turns SET user='朗読会の会場は北館' WHERE id=?", old);
  f.add('さらに別の話');
  assert.equal(list().total, 0);
  assert.throws(apply);
  f.n.command(f.p, {op:'pauseLearning'});
  assert.throws(list);
  assert.equal(f.n.rows('SELECT * FROM turnRevisions').length, 0);
});
