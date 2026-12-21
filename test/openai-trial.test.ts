import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('OpenAI trial is offline by default, isolated and limited to one attempt', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'trial-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const stub = join(home, 'stub.mjs');
  writeFileSync(
    stub,
    `
 import assert from 'node:assert/strict';
 globalThis.fetch=async(url,init)=>{
   const body=JSON.parse(init.body);
   assert.equal(url,'https://api.openai.com/v1/responses');
   assert.equal(body.store,false);
   assert.equal(body.max_output_tokens,384);
   assert.match(body.input,/架空の歩数/);
   assert.equal(body.tools,undefined);
   console.log('mock only');
   return Response.json({usage:{input_tokens:450,output_tokens:23},output:[{content:[{type:'output_text',text:'私は、まずゼロ歩の表情を確認したいな。'}]}]});
 };
 `,
  );
  const run = (...args: string[]) =>
    spawnSync(process.execPath, ['--import', stub, 'scripts/openai-trial.ts', ...args], {
      encoding: 'utf8',
      env: { HOME: home, USERPROFILE: home, OPEN_AI_API_KEY: 'mock-only' },
    });
  const offline = run();
  assert.equal(offline.status, 0);
  assert.doesNotMatch(offline.stdout, /mock only/);
  const live = run('--live');
  assert.equal(live.status, 0, live.stderr);
  assert.equal(live.stdout.match(/mock only/g)?.length, 1);
  assert.match(live.stdout, /"estimatedMicros":542/);
  assert.match(live.stdout, /ゼロ歩/);
  const again = run('--live');
  assert.notEqual(again.status, 0);
  assert.doesNotMatch(again.stdout, /mock only/);
});
