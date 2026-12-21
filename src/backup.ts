import { backup, DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

process.umask(0o077);
const path = process.env.NAVI_DB || fileURLToPath(new URL('../data/navi.sqlite', import.meta.url));
const folder = fileURLToPath(new URL('../data/backups/', import.meta.url));
mkdirSync(folder, { recursive: true, mode: 0o700 });
const target = join(folder, Date.now() + '-' + randomUUID() + '.sqlite');
const source = new DatabaseSync(path, { readOnly: true });
try {
  await backup(source, target);
  chmodSync(target, 0o600);
  const db = new DatabaseSync(target, { readOnly: true });
  try {
    if (db.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok')
      throw Error('バックアップの整合性を確認できません。');
    console.log(target);
  } finally {
    db.close();
  }
} finally {
  source.close();
}
