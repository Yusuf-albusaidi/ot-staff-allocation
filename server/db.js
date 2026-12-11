// SQLite storage (Node's built-in node:sqlite, no native add-ons).
// The database file lives in DATA_DIR (default ./data), outside the web root.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export const DATA_DIR = path.resolve(process.env.OT_DATA_DIR || path.join(process.cwd(), 'data'));

const MIGRATIONS = [
  `
  CREATE TABLE users(
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name TEXT,
    role TEXT NOT NULL CHECK (role IN ('admin','team_leader','viewer')),
    password_hash TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE sessions(
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );
  CREATE TABLE settings(
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by TEXT
  );
  CREATE TABLE staff(
    staff_id TEXT PRIMARY KEY,
    full_name TEXT NOT NULL,
    display_name TEXT,
    category TEXT NOT NULL DEFAULT 'unknown',
    specialty TEXT,
    roster_department TEXT,
    seniority TEXT CHECK (seniority IN ('senior','junior') OR seniority IS NULL),
    active INTEGER NOT NULL DEFAULT 1,
    verified INTEGER NOT NULL DEFAULT 0,
    fixed_assignment TEXT,
    notes TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE rosters(
    id INTEGER PRIMARY KEY,
    file_hash TEXT NOT NULL,
    file_name TEXT,
    stored_file TEXT,
    title TEXT,
    period_start TEXT,
    period_end TEXT,
    status TEXT NOT NULL CHECK (status IN ('preview','confirmed','discarded','superseded','withdrawn')),
    parse_json TEXT NOT NULL,
    staff_count INTEGER,
    uploaded_by TEXT,
    uploaded_at TEXT NOT NULL,
    confirmed_by TEXT,
    confirmed_at TEXT
  );
  CREATE TABLE roster_duties(
    roster_id INTEGER NOT NULL REFERENCES rosters(id) ON DELETE CASCADE,
    staff_id TEXT NOT NULL,
    date TEXT NOT NULL,
    code TEXT NOT NULL,
    PRIMARY KEY (roster_id, staff_id, date)
  );
  CREATE INDEX roster_duties_date ON roster_duties(date);
  CREATE TABLE allocations(
    date TEXT PRIMARY KEY,
    status TEXT NOT NULL CHECK (status IN ('draft','final')),
    version INTEGER NOT NULL,
    data TEXT NOT NULL,
    updated_by TEXT,
    updated_at TEXT NOT NULL,
    published_by TEXT,
    published_at TEXT
  );
  CREATE TABLE allocation_versions(
    id INTEGER PRIMARY KEY,
    date TEXT NOT NULL,
    version INTEGER NOT NULL,
    status TEXT NOT NULL,
    data TEXT NOT NULL,
    saved_by TEXT,
    saved_at TEXT NOT NULL,
    note TEXT
  );
  CREATE INDEX allocation_versions_date ON allocation_versions(date, version);
  CREATE TABLE audit_log(
    id INTEGER PRIMARY KEY,
    at TEXT NOT NULL,
    username TEXT,
    action TEXT NOT NULL,
    entity TEXT,
    entity_id TEXT,
    detail TEXT
  );
  CREATE INDEX audit_at ON audit_log(at);
  `,
  // 2: new staff in orientation (3 months from this date, shown with * on the sheet)
  `
  ALTER TABLE staff ADD COLUMN orientation_start TEXT;
  `,
];

export function openDb(file = path.join(DATA_DIR, 'ot.db')) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec('CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT)');
  const row = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get();
  let version = row ? Number(row.value) : 0;
  while (version < MIGRATIONS.length) {
    tx(db, () => {
      db.exec(MIGRATIONS[version]);
      version++;
      db.prepare("INSERT INTO meta(key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(version));
    });
  }
  return db;
}

export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export const now = () => new Date().toISOString();

export function audit(db, username, action, entity, entityId, detail) {
  db.prepare('INSERT INTO audit_log(at, username, action, entity, entity_id, detail) VALUES (?,?,?,?,?,?)').run(
    now(), username || null, action, entity || null, entityId == null ? null : String(entityId), detail === undefined ? null : JSON.stringify(detail),
  );
}
