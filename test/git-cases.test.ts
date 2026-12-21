import test from 'node:test';
import assert from 'node:assert/strict';
import { cases, nested, verify } from '../scripts/git-cases.ts';

test('Git CLI accepts reference rules and detects missing or overbroad ignores', () => {
  for (const item of [...cases, ...nested]) {
    assert.equal(verify(item, item.reference), '', item.rule);
    assert.match(verify(item, '*'), /should be visible/);
    assert.match(verify(item, '# no patterns'), /should be ignored/);
  }
});
test('Git benchmark rejects malformed output and reports only test paths', () => {
  for (const text of ['', 'a'.repeat(1501), '\0', '```gitignore\n*\n```'])
    assert.match(verify(cases[0], text), /Expected raw/);
  assert.equal(verify(cases[0], cases[0].reference + '\n/a.txt'), 'a.txt should be visible');
});
