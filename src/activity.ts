import { randomBytes, createHash } from 'node:crypto';
import { ingest, type Line } from './collect.ts';
import { check, str } from './domain.ts';
import type { Navi } from './core.ts';
import { ideaSnippets, safeExcerpt } from './ideas.ts';

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
export function pairActivity(n: Navi, project: string) {
  const key = randomBytes(32).toString('hex');
  n.run('INSERT OR REPLACE INTO activityLink(project,digest) VALUES(?,?)', project, hash(key));
  return key;
}
// This endpoint is write-only. No project, speaker, tool, or prompt can be selected by the caller.
export function receiveActivity(n: Navi, key: string, body: any) {
  check(/^[a-f0-9]{64}$/.test(key));
  const link = n.row('SELECT project FROM activityLink WHERE digest=?', hash(key));
  check(link, '接続コードを確認してください。');
  const project = link.project;
  if (!n.learning(project)) return { paused: true };
  if (body.probe === true) return { ready: true };
  check(Array.isArray(body.prompts) && body.prompts.length > 0 && body.prompts.length <= 60);
  const lines: Line[] = [];
  for (const raw of body.prompts) {
    const text = str(raw, 32000);
    if (!safeExcerpt(text)) continue;
    // Imported text is private. Persist only explicit idea snippets, not the whole activity card.
    for (const snippet of ideaSnippets(text))
      lines.push({ source: 'Gemini', speaker: '本人', body: snippet, stamp: '' });
  }
  const added = lines.length ? ingest(n, project, lines, 'activity:' + hash(JSON.stringify(lines))) : 0;
  n.run(
    'UPDATE activityLink SET checked=?,seen=?,added=? WHERE project=?',
    n.now(),
    body.prompts.length,
    added,
    project,
  );
  return { added };
}
