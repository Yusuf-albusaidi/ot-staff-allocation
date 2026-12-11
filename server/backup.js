// Backups: a consistent copy of the database (VACUUM INTO) kept in
// DATA_DIR/backups, made at start-up and every 24 hours; the newest
// OT_BACKUP_KEEP copies (default 30) are kept. Uploaded PDFs never change once
// stored, so copying DATA_DIR/uploads alongside is enough for a full restore.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './db.js';

export const BACKUP_DIR = path.join(DATA_DIR, 'backups');

export function backupNow(db, label = 'auto') {
  fs.mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const file = path.join(BACKUP_DIR, `ot-${stamp}-${label.replace(/[^a-z0-9-]/gi, '')}.db`);
  db.prepare('VACUUM INTO ?').run(file);
  prune();
  return file;
}

export function listBackups() {
  if (!fs.existsSync(BACKUP_DIR)) return [];
  return fs.readdirSync(BACKUP_DIR).filter((f) => f.endsWith('.db')).sort().reverse()
    .map((f) => ({ file: f, size: fs.statSync(path.join(BACKUP_DIR, f)).size }));
}

function prune() {
  const keep = Number(process.env.OT_BACKUP_KEEP || 30);
  for (const b of listBackups().slice(keep)) fs.rmSync(path.join(BACKUP_DIR, b.file), { force: true });
}

export function scheduleBackups(db) {
  try {
    backupNow(db, 'startup');
  } catch (e) {
    console.error('Backup failed:', e.message);
  }
  const t = setInterval(() => {
    try {
      backupNow(db, 'daily');
    } catch (e) {
      console.error('Backup failed:', e.message);
    }
  }, 24 * 3600e3);
  t.unref();
}
