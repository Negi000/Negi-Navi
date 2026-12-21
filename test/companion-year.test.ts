import test from 'node:test';
import assert from 'node:assert/strict';
import { Navi } from '../src/core.ts';
import { year } from '../src/companion-year.ts';
import { threads } from '../src/interests.ts';
import { wishes } from '../src/wishes.ts';
import { covered, noteSource } from '../src/proposal-source.ts';

test('four fortnight cycles, reminders, style, growth and one contact per source', async () => {
  const result = await year(56);
  assert.deepEqual(result.issues, {});
  assert.equal(result.echoes, 4);
  assert.equal(result.offers, 4);
  assert.equal(result.dialogue.calls, 4);
  assert.equal(result.values, 'joy');
});
test('past attempts are open exactly until completion or a newer start', () => {
  const now = Date.parse('2026-01-01T10:00+09:00');
  const n = new Navi(':memory:', () => now);
  try {
    // Compare the indexed query with the original quantified definition.
    const stages = ['done', 'stuck', 'tried', 'found', 'next'];
    let cases = 0;
    for (const a of stages)
      for (const b of stages)
        for (const c of stages) {
          const p = '案件' + cases++;
          const rows = [a, b, c, 'tried', 'found'];
          const ids = rows.map((stage, i) => {
            const id = Number(
              n.run("INSERT INTO turns(project,user,answer,at,mode) VALUES(?,'','','0','local')", p)
                .lastInsertRowid,
            );
            n.run(
              "INSERT INTO diary(turn,project,day,stage,body,topic,at) VALUES(?,?,?,?,'描画処理を試した','描画処理',?)",
              id,
              p,
              String(i),
              stage,
              now + i,
            );
            return id;
          });
          const open = rows
            .slice(0, 3)
            .some((x, i) => ['stuck', 'tried', 'next'].includes(x) && !rows.slice(i, 4).includes('done'));
          assert.equal(
            threads(n, p).some((x) => x.entry === ids[3]),
            !open,
            rows.join(' '),
          );
        }
    assert.equal(cases, 125);
  } finally {
    n.close();
  }
});
test('rollback, edits, reset and stale evidence cannot keep a cached wish or stop a new version', async (t) => {
  let now = Date.parse('2027-01-01T10:00+09:00');
  const n = new Navi(':memory:', () => now);
  t.after(() => n.close());
  const p = 'ホーム';
  for (const text of ['歩数表示が動かない', '歩数表示を試した', '歩数表示が直った']) {
    await n.chat(p, text);
    now += 86400000;
  }
  const prior = wishes(n, p)[0];
  assert.ok(prior);
  assert.throws(
    () =>
      n.tx(() => {
        n.run('DELETE FROM diary WHERE turn=?', prior.id);
        assert.deepEqual(wishes(n, p), []);
        throw Error('rollback');
      }),
    /rollback/,
  );
  assert.deepEqual(wishes(n, p)[0], prior);
  noteSource(n, prior.source);
  assert.ok(covered(n, prior.source, n.day(), now));
  n.command(p, { op: 'editEntry', id: prior.id, version: 1, stage: 'done', body: '歩数表示が完成した' });
  const current = wishes(n, p)[0];
  assert.notEqual(current.key, prior.key);
  assert.ok(!covered(n, current.source, n.day(), now));
  n.command(p, { op: 'clear' });
  assert.deepEqual(wishes(n, p), []);
  assert.equal(n.rows('SELECT * FROM proposalSources').length, 0);
});
test('no AI budget: explain the limit when there is no local answer and keep known answers', async (t) => {
  const n = new Navi(':memory:', Date.now, async () => {
    throw Error('not expected');
  });
  t.after(() => n.close());
  n.dialogueLimits = { daily: 0, monthly: 0 };
  const ask = (s: string) => n.chat('p', s, true, false, false, {});
  assert.match((await ask('設計を比較して')).answer, /枠/);
  await n.chat('p', '覚えて：端末=ラズパイ4');
  assert.match((await ask('端末は？')).answer, /ラズパイ4/);
  assert.equal(n.rows('SELECT * FROM dialogueCalls').length, 0);
});
test('listening follows a short exchange, not an old or unrelated disclosure', async (t) => {
  let now = Date.parse('2027-01-01T10:00+09:00');
  const n = new Navi(':memory:', () => now);
  t.after(() => n.close());
  const say = async (s: string, p = 'p') => (await n.chat(p, s)).answer;
  const first = await say('今日は疲れた');
  assert.equal(await say('しんどい', 'other'), first);
  const next = await say('まだしんどい'),
    last = await say('つらい');
  assert.equal(new Set([first, next, last]).size, 3);
  assert.doesNotMatch(next + last, /[？?！!]/);
  now += 16 * 60000;
  assert.equal(await say('疲れた'), first);
});
