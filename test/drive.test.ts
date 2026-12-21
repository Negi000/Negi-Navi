import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { spawnSync, execFileSync } from 'node:child_process';
import { Navi } from '../src/core.ts';
import { scanner } from '../src/collect.ts';
test('rclone local backend downloads only supported archives, without modifying source', async (t) => {
  if (spawnSync('rclone', ['version']).status !== 0 || spawnSync('python3', ['-V']).status !== 0) {
    t.skip('Optional rclone and Python 3');
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), 'navi-rclone-'));
  const before = process.env.RCLONE_CONFIG;
  const n = new Navi(':memory:');
  t.after(() => {
    if (before === undefined) delete process.env.RCLONE_CONFIG;
    else process.env.RCLONE_CONFIG = before;
    n.close();
    rmSync(dir, { recursive: true, force: true });
  });
  process.env.RCLONE_CONFIG = join(dir, 'test.conf');
  writeFileSync(process.env.RCLONE_CONFIG, '[demo]\ntype = local\n');
  mkdirSync(join(dir, 'Takeout'));
  const archive = join(dir, 'Takeout', 'test.zip');
  execFileSync('python3', [
    '-I',
    '-c',
    `import sys,zipfile,json
with zipfile.ZipFile(sys.argv[1],'w') as z:
 z.writestr('Takeout/Gemini Apps/MyActivity.json',json.dumps([dict(header='Gemini Apps',title='Prompted 散歩するゲームを作りたい')]))
 z.writestr('Takeout/My Activity/Gemini Apps/MyActivity.html','<div class="content-cell">育成機能を作りたい<script>ignore</script></div>')
 z.writestr('Takeout/My Activity/Maps/MyActivity.html','<div class="content-cell">地図を作りたい</div>')
 z.writestr('unrelated.txt','ignore')
`,
    archive,
  ]);
  const w = scanner(n, '', 'ホーム', 'demo:' + join(dir, 'Takeout'));
  await w.scan();
  assert.equal(w.status.errors, 0);
  assert.equal(w.status.added, 2);
  assert.equal(n.board('ホーム', '').list.length, 2);
  assert.equal(n.board('ホーム', '').list[0].speaker, '不明');
  assert.equal(n.board('ホーム', '').list[0].body, '育成機能を作りたい');
  await w.scan();
  assert.equal(w.status.added, 0);
  assert.ok(existsSync(archive));
});

test('Dot notes are separate AI suggestions, private, repeatable and fail closed', async (t) => {
  if (spawnSync('rclone', ['version']).status !== 0) return t.skip('Optional rclone');
  const dir = mkdtempSync(join(tmpdir(), 'navi-doc-'));
  const before = process.env.RCLONE_CONFIG;
  const n = new Navi(':memory:');
  t.after(() => {
    if (before === undefined) delete process.env.RCLONE_CONFIG;
    else process.env.RCLONE_CONFIG = before;
    n.close();
    rmSync(dir, { recursive: true, force: true });
  });
  process.env.RCLONE_CONFIG = join(dir, 'test.conf');
  writeFileSync(process.env.RCLONE_CONFIG, '[demo]\ntype = local\n');
  const path = join(dir, 'NaviIdeas.txt');
  const w = scanner(n, '', '壁打ち', '', 'demo:' + path);
  const first = '\uFEFFNAVI-IDEAS-1\r\nwalk-01 | 歩数で相棒の育成\r\n';
  writeFileSync(path, first);
  await w.scan();
  assert.equal(w.status.errors, 0);
  assert.equal(w.status.added, 1);
  const idea = n.board('壁打ち', '').list[0];
  assert.equal(idea.speaker, 'AI');
  assert.equal(idea.source, 'Dot要約');
  await w.scan();
  assert.equal(w.status.added, 0);
  const next = first + 'nav-02 | 眼鏡での道案内\n';
  for (const bad of ['本人の発言', next + 'walk-01 | 古いIDの再使用', next + 'nav-03 | 秘密の認証コード']) {
    writeFileSync(path, bad);
    await w.scan();
    assert.equal(w.status.errors, 1);
    assert.equal(n.board('壁打ち', '').list.length, 1);
  }
  writeFileSync(path, next);
  await w.scan();
  assert.equal(w.status.added, 1);
  assert.equal(n.board('壁打ち', '').list.length, 2);
  assert.equal(n.board('ホーム', '').list.length, 0);
});

test('daily dot report distinguishes missing, zero, unfinished, corrupt, mixed and replayed batches', async (t) => {
  if (spawnSync('rclone', ['version']).status !== 0) return t.skip('Optional rclone');
  const dir = mkdtempSync(join(tmpdir(), 'navi-report-'));
  const before = process.env.RCLONE_CONFIG;
  const n = new Navi(':memory:');
  t.after(() => {
    if (before === undefined) delete process.env.RCLONE_CONFIG;
    else process.env.RCLONE_CONFIG = before;
    n.close();
    rmSync(dir, { recursive: true, force: true });
  });
  process.env.RCLONE_CONFIG = join(dir, 'demo.conf');
  writeFileSync(process.env.RCLONE_CONFIG, '[demo]\ntype = local\n');
  const path = join(dir, 'NaviIdeas.txt');
  const w = scanner(n, '', '壁打ち', '', 'demo:' + path);
  await w.scan();
  assert.equal(w.status.dot?.state, 'read');
  const zero = 'NAVI-IDEAS-2\n!done 2025-01-01 0\n';
  const batch =
    zero +
    'chat-one | 道案内を眼鏡に表示\ndirect-two | 家電を音声で操作\nunknown-three | 毎日の開発日誌を作成\n';
  const run = async (data: string) => {
    writeFileSync(path, data);
    await w.scan();
    return w.status.dot!;
  };
  assert.equal((await run(zero)).state, 'done');
  assert.equal((await run(batch)).state, 'unfinished');
  for (const bad of ['!done 2025-01-02 2', '!done 2025-01-01 3', '!done 2025-02-30 3']) {
    assert.equal((await run(batch + bad)).state, 'format');
  }
  assert.equal(n.board('壁打ち', '').list.length, 0);
  const done = batch + '!done 2025-01-02 3';
  assert.deepEqual(await run(done), {
    state: 'done',
    day: '2025-01-02',
    chat: 1,
    direct: 1,
    unknown: 1,
    total: 3,
    added: 3,
  });
  assert.equal((await run(done)).added, 0);
  assert.equal((await run(done + '\n!done 2025-01-03 0')).total, 0);
  assert.equal(n.board('壁打ち', '').list.length, 3);
  assert.ok(!JSON.stringify(w.status).includes('家電'));
});
