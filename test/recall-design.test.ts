// Executable design experiment. IDs only, no changes to live recall or API payloads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Navi } from '../src/core.ts';
import { conversationContext } from '../src/conversation-context.ts';

test('a confirmed revision path crosses topics without reviving withdrawn or hidden evidence', (t) => {
  let now = Date.now();
  const n = new Navi(':memory:', () => now);
  t.after(() => n.close());
  const add = (text: string, project = '読書', mode = 'auto-api') =>
    Number(n.run('INSERT INTO turns(project,user,at,mode) VALUES(?,?,?,?)', project, text, now, mode).lastInsertRowid);
  const first = add('朗読会の会場は北館で決定');
  add('表紙は緑がいい');
  const second = add('訂正、南館にします');
  now += 86400000;
  // Existing lexical retrieval finds the subject but loses the non-adjacent correction.
  const selected = conversationContext(n, '読書', 'auto-api', '朗読会の会場は？').stats.sources;
  assert.ok(selected.includes(first));

  n.db.exec(`CREATE TEMP TABLE revisions(
    prior INTEGER PRIMARY KEY, successor INTEGER UNIQUE NOT NULL CHECK(successor>prior),
    relation TEXT NOT NULL CHECK(relation IN ('replace','withdraw'))
  ) STRICT`);
  const link = (a: number, b: number, kind = 'replace') =>
    n.run('INSERT INTO revisions VALUES(?,?,?)', a, b, kind);
  const resolve = () => {
    if (!n.learning('読書')) return [];
    // Traverse IDs first. A missing, hidden or out-of-scope link invalidates the whole path.
    const rows = n.rows(`WITH RECURSIVE path(id,kind) AS (
      SELECT ?, 'start' UNION ALL
      SELECT successor,relation FROM revisions JOIN path ON prior=path.id
    ) SELECT path.id,kind,t.id AS visible FROM path LEFT JOIN turns t
      ON path.id=t.id AND t.project=? AND t.mode=? AND t.archived=0 AND t.at BETWEEN ? AND ?
      ORDER BY path.id`, first, '読書', 'auto-api', now - 30 * 86400000, now);
    return rows.some(r => !r.visible || r.kind === 'withdraw') ? [] : rows.map(r => r.id);
  };
  link(first, second);
  assert.deepEqual(resolve(), [first, second]);
  assert.throws(() => link(second, first));
  const third = add('西館に決め直した');
  assert.throws(() => link(first, third));
  link(second, third);
  assert.deepEqual(resolve(), [first, second, third]);
  for (const field of ['archived=1', "mode='gemini'", "project='別件'"]) {
    n.run('UPDATE turns SET ' + field + ' WHERE id=?', second);
    assert.deepEqual(resolve(), []);
    n.run("UPDATE turns SET archived=0,mode='auto-api',project='読書' WHERE id=?", second);
  }
  assert.deepEqual(resolve(), [first, second, third]);
  n.run('UPDATE turns SET archived=1 WHERE id=?', third);
  assert.deepEqual(resolve(), []);
  n.run('UPDATE turns SET archived=0 WHERE id=?', third);
  link(third, add('この件は白紙に戻す'), 'withdraw');
  assert.deepEqual(resolve(), []);
  n.run('DELETE FROM turns WHERE id=?', third);
  assert.deepEqual(resolve(), []);
});
