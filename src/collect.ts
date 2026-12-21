import { createHash } from 'node:crypto';
import { readFile, readdir, lstat, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { check, str } from './domain.ts';
import { ideaFromChat, ideaSnippets, safeExcerpt, type Workshop } from './ideas.ts';
export type Line = {
  source: 'ChatGPT' | 'Gemini' | 'Dot要約';
  speaker: '本人' | 'AI' | '不明';
  body: string;
  stamp: string;
};
const digest = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
const limit = 64 * 1024 * 1024;
export function parseHistory(data: any): Line[] {
  const result: Line[] = [];
  const add = (source: Line['source'], speaker: Line['speaker'], v: any, stamp: any) => {
    if (typeof v !== 'string' || !v.trim()) return;
    result.push({ source, speaker, body: v.trim(), stamp: String(stamp ?? '') });
  };
  const list = Array.isArray(data) ? data : (data?.conversations ?? [data]);
  check(Array.isArray(list));
  for (const c of list) {
    if (
      typeof c?.prompt === 'string' &&
      (typeof c.fullTime === 'string' || typeof c.ts === 'number') &&
      !c.source &&
      !c.mapping
    ) {
      add('Gemini', '本人', c.prompt, c.fullTime ?? c.ts);
    } else if (c?.mapping && c.current_node) {
      const chain = [],
        seen = new Set();
      let id = c.current_node;
      while (id && Object.hasOwn(c.mapping, id) && !seen.has(id)) {
        seen.add(id);
        const node = c.mapping[id];
        chain.push(node?.message);
        id = node?.parent;
      }
      for (const m of chain.reverse()) {
        const role = m?.author?.role;
        if (
          !['user', 'assistant'].includes(role) ||
          m.metadata?.is_visually_hidden_from_conversation ||
          (m.recipient && m.recipient !== 'all') ||
          !Array.isArray(m.content?.parts)
        )
          continue;
        add(
          'ChatGPT',
          role === 'user' ? '本人' : 'AI',
          m.content.parts.filter((s: any) => typeof s === 'string').join('\n'),
          m.id ?? m.create_time,
        );
      }
    } else if (c?.source === 'ChatGPT' || c?.source === 'Gemini') {
      const turns = Array.isArray(c.messages) ? c.messages : [c];
      for (const m of turns) {
        const role = m?.role ?? m?.speaker;
        add(
          c.source,
          ['user', '本人'].includes(role)
            ? '本人'
            : ['assistant', 'model', 'AI'].includes(role)
              ? 'AI'
              : '不明',
          m?.text ?? m?.body,
          m?.id ?? m?.time,
        );
      }
    } else if (
      /gemini|bard/i.test([c?.header, ...(Array.isArray(c?.products) ? c.products : [])].join(' ')) &&
      typeof c.title === 'string'
    ) {
      const prompt = c.title.match(/^(?:Prompted\s+|プロンプト[：:]\s*|質問[：:]\s*)(.+)$/is);
      add('Gemini', prompt ? '本人' : '不明', prompt?.[1] ?? c.title, c.time);
      if (typeof c.response === 'string') add('Gemini', 'AI', c.response, c.time);
    }
  }
  return result;
}
export function ingest(n: Workshop, project: string, lines: Line[], hash: string) {
  project = str(project, 60);
  if (n.row('SELECT 1 FROM paused WHERE project=?', project)) return 0;
  check(lines.length > 0, '対応する履歴がありません。');
  return n.tx(() => {
    if (!n.run('INSERT OR IGNORE INTO receipts VALUES(?,?)', project, hash).changes) return 0;
    let count = 0;
    for (const { body, source, speaker, stamp } of lines) {
      if (body.length > 32000 || body.includes('\0') || !safeExcerpt(body)) continue;
      const fingerprint = digest(JSON.stringify([source, speaker, stamp, body]));
      if (n.row('SELECT 1 FROM receipts WHERE project=? AND hash=?', project, 'removed:' + fingerprint))
        continue;
      const row = n.run(
        'INSERT OR IGNORE INTO inbox(project,source,speaker,body,fingerprint,at) VALUES(?,?,?,?,?,?)',
        project,
        source,
        speaker,
        body,
        fingerprint,
        n.now(),
      );
      if (!row.changes) continue;
      count++;
      if (source === 'Dot要約') {
        const id = n.capture(project, source, 'AI', body);
        if (id) n.run('UPDATE ideas SET origin=? WHERE id=?', Number(row.lastInsertRowid), id);
        continue;
      }
      if (source === 'Gemini' && speaker === '本人') {
        for (const part of ideaSnippets(body)) {
          const id = n.capture(project, source, speaker, part);
          if (id) n.run('UPDATE ideas SET origin=? WHERE id=?', Number(row.lastInsertRowid), id);
        }
        continue;
      }
      const excerpts = body
        .split(/[。！!\n]/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 6 && s.length <= 360);
      let saved = 0;
      for (const s of excerpts) {
        if (
          !ideaFromChat(s) &&
          !/(?:したらどう|にしてみては|という案|にする案|を提案します|組み合わせる|おすすめです|という仕組み)/.test(
            s,
          )
        )
          continue;
        const id = n.capture(project, source, speaker, s);
        if (id) n.run('UPDATE ideas SET origin=? WHERE id=?', Number(row.lastInsertRowid), id);
        if (++saved === 3) break;
      }
    }
    return count;
  });
}
// Optional read-only rclone source. Only staged downloads are removed.
export async function driveFiles(
  n: Workshop,
  remote: string,
  project: string,
  consume: (path: string) => Promise<void>,
) {
  check(
    /^[A-Za-z0-9_ -]+:[^:]+$/.test(remote) && !remote.startsWith('-'),
    'rclone の専用フォルダを指定してください。',
  );
  const cli = promisify(execFile);
  const list = JSON.parse(
    (await cli('rclone', ['lsjson', remote, '--files-only', '--max-depth', '1'], { timeout: 60000 })).stdout,
  );
  let failures = 0;
  for (const f of list) {
    if (n.row('SELECT 1 FROM paused WHERE project=?', project)) break;
    if (!/^[^/\\]+\.(?:json|zip)$/i.test(f.Name)) continue;
    const mark = 'remote:' + digest(JSON.stringify([remote, f.Name, f.ModTime, f.Size]));
    if (n.row('SELECT 1 FROM receipts WHERE project=? AND hash=?', project, mark)) continue;
    const staging = await mkdtemp(join(tmpdir(), 'navi-drive-'));
    try {
      check(f.Size > 0 && f.Size <= limit * 8);
      const file = join(staging, 'history.' + f.Name.split('.').at(-1));
      await cli(
        'rclone',
        [
          'copyto',
          remote.replace(/\/$/, '') + '/' + f.Name,
          file,
          '--max-transfer',
          '512M',
          '--cutoff-mode',
          'HARD',
        ],
        { timeout: 180000 },
      );
      if (n.row('SELECT 1 FROM paused WHERE project=?', project)) break;
      await consume(file);
      n.run('INSERT OR IGNORE INTO receipts VALUES(?,?)', project, mark);
    } catch {
      failures++;
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }
  return failures;
}
// Read a single private Google Doc via rclone's plain-text export.
// Keep model-written summaries distinct from the user's own statements.
function dotStatus() {
  return { state: 'pending', day: '', total: 0, direct: 0, chat: 0, unknown: 0, added: 0 };
}
async function dotIdeas(n: Workshop, project: string, doc: string, report: ReturnType<typeof dotStatus>) {
  report.state = 'read';
  check(/^[a-zA-Z0-9_][a-zA-Z0-9_ -]*:[^:\r\n]*\/NaviIdeas\.txt$/.test(doc));
  const { stdout } = await promisify(execFile)('rclone', ['cat', doc, '--drive-export-formats', 'txt'], {
    timeout: 90000,
    maxBuffer: 1024 * 1024,
  });
  report.state = 'format';
  const lines = stdout
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const header = lines.shift();
  const daily = header === 'NAVI-IDEAS-2';
  check(daily || header === 'NAVI-IDEAS-1');
  const ids = new Set<string>();
  const ideas: Line[] = [];
  let start = 0;
  for (const line of lines) {
    if (daily && line.startsWith('!')) {
      const done = /^!done (\d{4}-\d{2}-\d{2}) (\d{1,5})$/.exec(line);
      check(done && done[1] > report.day && Number(done[2]) === ideas.length - start);
      const day = new Date(done[1] + 'T00:00:00Z');
      check(day.toISOString().slice(0, 10) === done[1] && day.getTime() <= Date.now() + 9 * 3600000);
      report.day = done[1];
      const batch = ideas.slice(start);
      report.total = batch.length;
      report.direct = batch.filter((i) => i.stamp.startsWith('direct-')).length;
      report.chat = batch.filter((i) => i.stamp.startsWith('chat-')).length;
      report.unknown = report.total - report.direct - report.chat;
      start = ideas.length;
      continue;
    }
    const match = /^([a-zA-Z0-9_-]{3,64}) *[|] *([^|]+)$/.exec(line);
    if (!match) throw new Error('Dotの書式エラー');
    const [, stamp, raw] = match;
    const body = raw.trim();
    check(
      !ids.has(stamp) && body.length >= 6 && body.length <= 360 && safeExcerpt(body) && !body.includes('\0'),
    );
    ids.add(stamp);
    if (daily) check(/^(direct|chat|unknown)-.+$/.test(stamp));
    ideas.push({ source: 'Dot要約', speaker: 'AI', stamp, body });
  }
  if (daily && (!report.day || start !== ideas.length)) {
    report.state = 'unfinished';
    return 0;
  }
  report.state = 'save';
  report.added = ideas.length ? ingest(n, project, ideas, 'dot:' + digest(stdout)) : 0;
  report.state = daily ? 'done' : 'legacy';
  return report.added;
}
export function scanner(n: Workshop, folder: string, project: string, remote = '', doc = '') {
  const previous = new Map<string, string>();
  const status = {
    project,
    checked: 0,
    errors: 0,
    added: 0,
    drive: !!(remote || doc),
    dot: doc ? dotStatus() : null,
  };
  let busy = false;
  return {
    status,
    async scan() {
      if (busy || n.row('SELECT 1 FROM paused WHERE project=?', project)) return;
      busy = true;
      let errors = 0,
        added = 0;
      try {
        const consume = async (path: string) => {
          const stat = await lstat(path);
          check(stat.isFile() && stat.size <= limit * 8);
          const mark = stat.size + ':' + stat.mtimeMs;
          if (previous.get(path) === mark) return;
          const zip = /\.zip$/i.test(path);
          check(zip || stat.size <= limit);
          const bytes = zip
            ? (
                await promisify(execFile)(
                  process.env.NAVI_PYTHON || 'python3',
                  ['-I', fileURLToPath(new URL('./archive.py', import.meta.url)), path],
                  { encoding: 'buffer', maxBuffer: limit, timeout: 60000 },
                )
              ).stdout
            : await readFile(path);
          const hash = digest(bytes);
          check(!n.row('SELECT 1 FROM paused WHERE project=?', project));
          if (!n.row('SELECT 1 FROM receipts WHERE project=? AND hash=?', project, hash)) {
            const data = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
            const lines = zip ? data.flatMap(parseHistory) : parseHistory(data);
            added += ingest(n, project, lines, hash);
          }
          if (folder && path.startsWith(join(folder, '/'))) previous.set(path, mark);
        };
        if (folder) {
          try {
            for (const f of await readdir(folder, { withFileTypes: true })) {
              if (!f.isFile() || !/\.(zip|json)$/i.test(f.name) || f.name.startsWith('.')) continue;
              try {
                await consume(join(folder, f.name));
              } catch {
                errors++;
              }
            }
          } catch {
            errors++;
          }
        }
        if (doc) {
          const report = dotStatus();
          try {
            added += await dotIdeas(n, project, doc, report);
          } catch {
            errors++;
          }
          status.dot = report;
        }
        if (remote) errors += await driveFiles(n, remote, project, consume);
      } catch {
        errors++;
      } finally {
        busy = false;
        status.checked = Date.now();
        status.errors = errors;
        status.added = added;
      }
    },
  };
}
