// HTTP API and static file server (node:http, no framework).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DATA_DIR, audit, now } from './db.js';
import {
  hashPassword, verifyPassword, passwordProblem, createSession, destroySession, userFromToken, readCookie, sessionCookie, clearCookie,
  loginBlocked, recordLoginFailure, clearLoginFailures, can, permissionsOf, ROLES,
} from './auth.js';
import * as store from './store.js';
import { parseRosterPdf, CATEGORY_LABELS } from './roster/parse.js';
import { buildDayXlsx } from './exportSheet.js';
import { backupNow, listBackups } from './backup.js';
import { parseClosureSchedule } from './schedule.js';
import { PENDING_CONFIRMATIONS, SPECIAL_AREAS } from '../shared/defaults.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATIC_DIRS = { '/shared/': path.join(ROOT, 'shared'), '/': path.join(ROOT, 'public') };
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const MAX_PDF = 25 * 1024 * 1024;
const MAX_JSON = 4 * 1024 * 1024;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };
const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
};
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function hospitalDate(tz, addDays = 0) {
  const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'Asia/Muscat', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + addDays);
  return d.toISOString().slice(0, 10);
}

class HttpError extends Error {
  constructor(status, message, extra) {
    super(message);
    this.status = status;
    Object.assign(this, extra);
  }
}

function send(res, status, body, headers = {}) {
  const isBuf = Buffer.isBuffer(body);
  const payload = isBuf ? body : JSON.stringify(body);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Cache-Control': 'no-store',
    ...(isBuf ? {} : { 'Content-Type': 'application/json; charset=utf-8' }),
    ...headers,
  });
  res.end(payload);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new HttpError(413, 'The upload is too large.'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const buf = await readBody(req, MAX_JSON);
  if (!buf.length) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    throw new HttpError(400, 'Invalid JSON.');
  }
}

function serveStatic(req, res, pathname) {
  let base = null;
  let rel = null;
  for (const [prefix, dir] of Object.entries(STATIC_DIRS)) {
    if (pathname.startsWith(prefix)) {
      base = dir;
      rel = pathname.slice(prefix.length);
      break;
    }
  }
  if (!base) return false;
  if (!rel || rel.endsWith('/')) rel += 'index.html';
  const file = path.resolve(base, decodeURIComponent(rel));
  if (!file.startsWith(base + path.sep)) return false;
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    // single-page app: unknown non-file paths get index.html
    if (base === STATIC_DIRS['/'] && !path.extname(rel)) {
      send(res, 200, fs.readFileSync(path.join(base, 'index.html')), { 'Content-Type': TYPES['.html'], 'Cache-Control': 'no-cache' });
      return true;
    }
    return false;
  }
  const type = TYPES[path.extname(file)] || 'application/octet-stream';
  send(res, 200, fs.readFileSync(file), { 'Content-Type': type, 'Cache-Control': /\.(woff2|png)$/.test(file) ? 'public, max-age=604800' : 'no-cache' });
  return true;
}

export function createApp(db, { secureCookies = false } = {}) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true, mode: 0o700 });

  const routes = [];
  const RAW = Symbol('raw body'); // the handler reads the request body itself (file uploads)
  const route = (method, pattern, perm, ...rest) => {
    const raw = rest[0] === RAW;
    const handler = rest[rest.length - 1];
    const keys = [];
    const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}$`);
    routes.push({ method, re, keys, perm, handler, raw });
  };
  const need = (user, perm) => {
    if (!user) throw new HttpError(401, 'Please sign in.');
    if (perm && !can(user, perm)) throw new HttpError(403, 'You do not have permission for this action.');
  };
  const checkDate = (d) => {
    if (!DATE_RE.test(d) || Number.isNaN(Date.parse(`${d}T00:00:00Z`))) throw new HttpError(400, 'Invalid date.');
    return d;
  };
  const tz = () => store.getStoredSettings(db).hospitalTimezone;

  // ------------------------------------------------------------ session ---
  route('GET', '/api/bootstrap', null, ({ user }) => ({
    user, permissions: permissionsOf(user), today: hospitalDate(tz()), tomorrow: hospitalDate(tz(), 1),
    periods: user ? store.confirmedPeriods(db) : [],
    needsSetup: db.prepare('SELECT COUNT(*) AS n FROM users').get().n === 0,
    categories: CATEGORY_LABELS,
  }));

  route('POST', '/api/login', 'public', async ({ req, body, res }) => {
    const username = String(body.username || '').trim().slice(0, 60);
    const password = String(body.password || '');
    const keys = [`u:${username.toLowerCase()}`, `ip:${req.socket.remoteAddress}`];
    if (loginBlocked(keys)) throw new HttpError(429, 'Too many failed sign-in attempts. Try again in 15 minutes.');
    const row = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
    if (!row || !row.active || !verifyPassword(password, row.password_hash)) {
      recordLoginFailure(keys);
      audit(db, username || null, 'login.failed', 'user', null, { ip: req.socket.remoteAddress });
      throw new HttpError(401, 'Wrong username or password.');
    }
    clearLoginFailures(keys);
    const s = createSession(db, row.id);
    audit(db, row.username, 'login', 'user', row.id);
    res.setHeader('Set-Cookie', sessionCookie(s.token, s.expires, secureCookies));
    return { ok: true };
  });

  route('POST', '/api/logout', null, ({ req, res, user }) => {
    destroySession(db, readCookie(req));
    if (user) audit(db, user.username, 'logout', 'user', user.id);
    res.setHeader('Set-Cookie', clearCookie(secureCookies));
    return { ok: true };
  });

  route('POST', '/api/me/password', 'view', ({ user, body }) => {
    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
    if (!verifyPassword(String(body.current || ''), row.password_hash)) throw new HttpError(400, 'Current password is wrong.');
    const problem = passwordProblem(body.next);
    if (problem) throw new HttpError(400, problem);
    db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(hashPassword(body.next), now(), user.id);
    audit(db, user.username, 'user.password', 'user', user.id);
    return { ok: true };
  });

  // ------------------------------------------------------------ settings ---
  route('GET', '/api/settings', 'view_staff', () => ({ settings: store.getSettings(db), pending: PENDING_CONFIRMATIONS }));
  route('PUT', '/api/settings', 'manage_settings', ({ body, user }) => {
    const patch = body.settings || {};
    if (patch.seniority && !(Number(patch.seniority.thresholdId) >= 0)) throw new HttpError(400, 'Seniority threshold must be a number.');
    if (patch.rooms) {
      const ids = new Set();
      for (const r of patch.rooms) {
        if (!r.id || !/^[A-Za-z0-9_-]{1,20}$/.test(r.id)) throw new HttpError(400, `Invalid room id "${r.id}".`);
        if (ids.has(r.id)) throw new HttpError(400, `Duplicate room id "${r.id}".`);
        ids.add(r.id);
        if (r.maxNurses !== undefined && (Number(r.maxNurses) > 3 || Number(r.maxNurses) < 0)) throw new HttpError(400, `${r.name}: maximum OT nurses must be between 0 and 3.`);
      }
    }
    if (patch.orderlyUnits !== undefined) {
      const ou = patch.orderlyUnits;
      const strings = (a) => Array.isArray(a) && a.every((x) => typeof x === 'string' && x.length <= 60);
      if (!ou || typeof ou !== 'object' || !['motCodes', 'mainHints', 'mainStaffIds'].every((k) => ou[k] === undefined || strings(ou[k]))) throw new HttpError(400, 'Orderly units: lists of duty codes, names and staff IDs.');
      patch.orderlyUnits = { motCodes: ou.motCodes || [], mainHints: ou.mainHints || [], mainStaffIds: ou.mainStaffIds || [] };
    }
    if (patch.weekendDays !== undefined && !(Array.isArray(patch.weekendDays) && patch.weekendDays.every((d) => Number.isInteger(d) && d >= 0 && d <= 6))) throw new HttpError(400, 'Weekend days must be weekdays 0–6.');
    if (patch.fixed) {
      for (const [k, f] of Object.entries(patch.fixed)) {
        delete f.resolved;
        const area = f.area || k;
        const roomIds = (patch.rooms || store.getStoredSettings(db).rooms).map((r) => r.id);
        if (!SPECIAL_AREAS[area] && !roomIds.includes(area)) throw new HttpError(400, `${f.label || k}: unknown area "${area}".`);
        for (const r of f.rota || []) {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(String(r.from)) || !/^\d{4}-\d{2}-\d{2}$/.test(String(r.to)) || r.from > r.to) throw new HttpError(400, `${f.label || k}: each rota needs a start and end date.`);
          if (!Array.isArray(r.staffIds)) r.staffIds = [];
        }
      }
    }
    if (patch.teamClosures !== undefined) {
      if (!Array.isArray(patch.teamClosures) || patch.teamClosures.length > 5000) throw new HttpError(400, 'Closures must be a list (at most 5000).');
      patch.teamClosures = patch.teamClosures.map((c) => {
        if (!c || !/^\d{4}-\d{2}-\d{2}$/.test(String(c.date)) || !String(c.team || '').trim()) throw new HttpError(400, 'Each closure needs a date (YYYY-MM-DD) and a team.');
        return { date: String(c.date), team: String(c.team).trim().slice(0, 60) };
      });
    }
    store.saveSettings(db, patch, user.username);
    return { settings: store.getSettings(db) };
  });

  // -------------------------------------------------------------- staff ---
  // read a closed-rooms schedule (.xlsx) and return the closures for review; saving happens through PUT /api/settings
  route('POST', '/api/settings/closures/parse', 'manage_settings', RAW, async ({ req, user }) => {
    const buf = await readBody(req, 5 * 1024 * 1024);
    if (buf.subarray(0, 2).toString('latin1') !== 'PK') throw new HttpError(400, 'The file is not an .xlsx workbook.');
    let result;
    try {
      result = parseClosureSchedule(buf);
    } catch (err) {
      throw new HttpError(400, `Could not read the workbook: ${err.message}`);
    }
    audit(db, user.username, 'settings.closures.parse', 'settings', 'teamClosures', { ok: result.ok, from: result.from, to: result.to, closures: result.closures.length });
    return result;
  });

  route('GET', '/api/staff', 'view_staff', () => ({ staff: store.listStaff(db) }));
  route('POST', '/api/staff', 'manage_staff', ({ body, user }) => ({ staff: store.upsertStaff(db, String(body.staffId || '').trim(), body, user.username, { create: true }) }));
  route('PUT', '/api/staff/:id', 'manage_staff', ({ params, body, user }) => ({ staff: store.upsertStaff(db, params.id, body, user.username) }));

  // ------------------------------------------------------------ rosters ---
  route('GET', '/api/rosters', 'upload_roster', () => ({ rosters: store.listRosters(db) }));
  route('POST', '/api/rosters', 'upload_roster', RAW, async ({ req, user }) => {
    const buf = await readBody(req, MAX_PDF);
    if (buf.subarray(0, 5).toString('latin1') !== '%PDF-') throw new HttpError(400, 'The file is not a PDF.');
    const fileName = decodeURIComponent(String(req.headers['x-file-name'] || 'roster.pdf')).replace(/[^\w .()-]/g, '_').slice(0, 120);
    const hash = crypto.createHash('sha256').update(buf).digest('hex');
    const dup = store.findActiveByHash(db, hash);
    if (dup) return { duplicate: true, roster: store.rosterSummary(dup), message: `This exact file was already uploaded (roster #${dup.id}, ${dup.status}).` };
    const parse = await parseRosterPdf(buf, { fileName, groupRules: store.getStoredSettings(db).groupRules });
    const storedFile = `${hash}.pdf`;
    fs.writeFileSync(path.join(UPLOAD_DIR, storedFile), buf, { mode: 0o600 });
    const id = store.insertPreview(db, parse, { fileName, storedFile, username: user.username });
    return { roster: rosterDetail(id) };
  });
  const rosterDetail = (id) => {
    const r = store.getRoster(db, id);
    if (!r) throw new HttpError(404, 'Roster not found.');
    const directory = new Map(store.listStaff(db).map((s) => [s.staffId, s]));
    const staff = r.parse.staff.map((s) => ({ ...s, known: directory.has(s.staffId), directory: directory.get(s.staffId) || null }));
    return { ...r, parse: { ...r.parse, staff }, replaces: r.status === 'preview' ? store.overlappingRosters(db, r.title, r.periodStart, r.periodEnd, r.id) : [] };
  };
  route('GET', '/api/rosters/:id', 'upload_roster', ({ params }) => ({ roster: rosterDetail(Number(params.id)) }));
  route('GET', '/api/rosters/:id/file', 'upload_roster', ({ params }) => {
    const r = store.getRoster(db, Number(params.id));
    if (!r || !r.storedFile) throw new HttpError(404, 'File not found.');
    return { file: fs.readFileSync(path.join(UPLOAD_DIR, r.storedFile)), type: 'application/pdf', name: r.fileName || 'roster.pdf' };
  });
  route('POST', '/api/rosters/:id/confirm', 'confirm_roster', ({ params, body, user }) => ({ result: store.confirmRoster(db, Number(params.id), body, user.username), roster: rosterDetail(Number(params.id)) }));
  route('POST', '/api/rosters/:id/discard', 'upload_roster', ({ params, user }) => {
    store.setRosterStatus(db, Number(params.id), 'discarded', user.username);
    return { ok: true };
  });
  route('POST', '/api/rosters/:id/withdraw', 'manage_settings', ({ params, user }) => {
    store.setRosterStatus(db, Number(params.id), 'withdrawn', user.username);
    return { ok: true };
  });

  // ---------------------------------------------------------------- day ---
  const canEditDate = (user, date) => can(user, 'edit_allocation') && (date >= hospitalDate(tz()) || can(user, 'edit_past'));

  route('GET', '/api/day/:date', 'view', ({ params, user }) => {
    const date = checkDate(params.date);
    const allocation = store.getAllocation(db, date);
    if (!can(user, 'view_drafts') && allocation.status !== 'final') {
      return { date, status: allocation.status === 'final' ? 'final' : null, published: false, message: 'No published allocation for this date yet.' };
    }
    const { settings, day, validation } = store.dayContext(db, date, allocation.data);
    const base = { date, weekday: day.weekday, weekend: day.weekend, status: allocation.status, version: allocation.version, updatedBy: allocation.updatedBy, updatedAt: allocation.updatedAt, publishedBy: allocation.publishedBy, publishedAt: allocation.publishedAt, data: allocation.data, people: day.people, rooms: day.rooms, validation, canEdit: canEditDate(user, date), periods: store.confirmedPeriods(db) };
    if (!can(user, 'view_drafts')) {
      // read-only users: only people who appear on the published sheet, no roster internals
      const A = allocation.data.assignments || {};
      base.people = day.people.filter((p) => A[p.staffId]).map(({ staffId, fullName, displayName, code, category, specialty, orientee, section }) => ({ staffId, fullName, displayName, code, category, specialty, orientee, section, available: true }));
      base.data = { assignments: A, roomOverrides: allocation.data.roomOverrides };
      base.validation = null;
      return base;
    }
    const duties = store.dutiesForDate(db, date);
    const history = store.rotationHistory(db, date, Number(settings.rotationDays) || 14);
    return { ...base, settings, directory: store.listStaff(db).filter((s) => s.active), duties, history };
  });

  route('PUT', '/api/day/:date', 'edit_allocation', ({ params, body, user }) => {
    const date = checkDate(params.date);
    if (!canEditDate(user, date)) throw new HttpError(403, 'Past allocations can only be edited by an administrator.');
    const action = ['draft', 'publish', 'unpublish'].includes(body.action) ? body.action : 'draft';
    if (action !== 'draft' && !can(user, 'publish')) throw new HttpError(403, 'You cannot publish allocations.');
    const saved = store.saveAllocation(db, date, { baseVersion: body.baseVersion, data: body.data, action, note: body.note }, user);
    return saved;
  });

  route('GET', '/api/day/:date/versions', 'view_drafts', ({ params }) => ({ versions: store.listVersions(db, checkDate(params.date)) }));
  // who changed what on this day (allocation saves, publishes, restores, exports)
  route('GET', '/api/day/:date/log', 'view_drafts', ({ params }) => ({ entries: store.changeLog(db, checkDate(params.date)) }));
  route('GET', '/api/day/:date/versions/:id', 'view_drafts', ({ params }) => {
    const v = store.getVersion(db, checkDate(params.date), Number(params.id));
    if (!v) throw new HttpError(404, 'Version not found.');
    return { version: v };
  });
  route('POST', '/api/day/:date/versions/:id/restore', 'restore_version', ({ params, body, user }) => {
    const date = checkDate(params.date);
    const v = store.getVersion(db, date, Number(params.id));
    if (!v) throw new HttpError(404, 'Version not found.');
    return store.saveAllocation(db, date, { baseVersion: body.baseVersion, data: v.data, action: 'draft', note: `restored version ${v.version}` }, user);
  });

  route('GET', '/api/day/:date/export.xlsx', 'view', ({ params, user }) => {
    const date = checkDate(params.date);
    const allocation = store.getAllocation(db, date);
    if (!can(user, 'view_drafts') && allocation.status !== 'final') throw new HttpError(404, 'No published allocation for this date.');
    const { day, settings } = store.dayContext(db, date, allocation.data);
    audit(db, user.username, 'allocation.export', 'allocation', date, { format: 'xlsx' });
    return { file: buildDayXlsx({ day, alloc: allocation.data, status: allocation.status, settings }), type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', name: `OT-allocation-${date}.xlsx` };
  });

  route('GET', '/api/allocations', 'view', ({ url, user }) => ({
    allocations: store.listAllocations(db, { from: url.searchParams.get('from'), to: url.searchParams.get('to'), finalOnly: !can(user, 'view_drafts') }),
  }));

  // -------------------------------------------------------------- users ---
  const userRow = (u) => ({ id: u.id, username: u.username, displayName: u.display_name, role: u.role, active: !!u.active, createdAt: u.created_at });
  route('GET', '/api/users', 'manage_users', () => ({ users: db.prepare('SELECT * FROM users ORDER BY username').all().map(userRow) }));
  route('POST', '/api/users', 'manage_users', ({ body, user }) => {
    const username = String(body.username || '').trim();
    if (!/^[A-Za-z0-9._-]{3,40}$/.test(username)) throw new HttpError(400, 'Username: 3–40 letters, digits, dot, dash or underscore.');
    if (!ROLES.includes(body.role)) throw new HttpError(400, 'Unknown role.');
    const problem = passwordProblem(body.password);
    if (problem) throw new HttpError(400, problem);
    if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) throw new HttpError(409, 'That username already exists.');
    const info = db.prepare('INSERT INTO users(username, display_name, role, password_hash, active, created_at, updated_at) VALUES (?,?,?,?,1,?,?)')
      .run(username, String(body.displayName || username).slice(0, 80), body.role, hashPassword(body.password), now(), now());
    audit(db, user.username, 'user.create', 'user', info.lastInsertRowid, { username, role: body.role });
    return { user: userRow(db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid)) };
  });
  route('PUT', '/api/users/:id', 'manage_users', ({ params, body, user }) => {
    const id = Number(params.id);
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    if (!u) throw new HttpError(404, 'User not found.');
    const role = body.role !== undefined ? body.role : u.role;
    const active = body.active !== undefined ? (body.active ? 1 : 0) : u.active;
    if (!ROLES.includes(role)) throw new HttpError(400, 'Unknown role.');
    if (u.role === 'admin' && (role !== 'admin' || !active)) {
      const admins = db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1").get().n;
      if (admins <= 1) throw new HttpError(409, 'At least one active administrator is required.');
    }
    let hash = u.password_hash;
    if (body.password) {
      const problem = passwordProblem(body.password);
      if (problem) throw new HttpError(400, problem);
      hash = hashPassword(body.password);
    }
    db.prepare('UPDATE users SET role = ?, active = ?, display_name = ?, password_hash = ?, updated_at = ? WHERE id = ?')
      .run(role, active, body.displayName !== undefined ? String(body.displayName).slice(0, 80) : u.display_name, hash, now(), id);
    if (!active || body.password) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    audit(db, user.username, 'user.update', 'user', id, { role, active: !!active, passwordReset: !!body.password });
    return { user: userRow(db.prepare('SELECT * FROM users WHERE id = ?').get(id)) };
  });

  // -------------------------------------------------------- audit/backup ---
  route('GET', '/api/audit', 'view_audit', ({ url }) => {
    const limit = Math.min(Number(url.searchParams.get('limit')) || 200, 1000);
    const q = url.searchParams.get('q');
    const rows = q
      ? db.prepare('SELECT * FROM audit_log WHERE action LIKE ? OR entity_id LIKE ? OR username LIKE ? ORDER BY id DESC LIMIT ?').all(`%${q}%`, `%${q}%`, `%${q}%`, limit)
      : db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?').all(limit);
    return { entries: rows.map((r) => ({ ...r, detail: r.detail ? JSON.parse(r.detail) : null })) };
  });
  route('GET', '/api/backups', 'manage_settings', () => ({ backups: listBackups() }));
  route('POST', '/api/backups', 'manage_settings', ({ user }) => {
    const file = backupNow(db, 'manual');
    audit(db, user.username, 'backup.create', 'backup', path.basename(file));
    return { backup: path.basename(file), backups: listBackups() };
  });

  // ------------------------------------------------------------ handler ---
  return async function handler(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname;
    try {
      if (!pathname.startsWith('/api/')) {
        if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed.');
        if (serveStatic(req, res, pathname)) return;
        throw new HttpError(404, 'Not found.');
      }
      // CSRF: state-changing API calls must come from our own scripts
      if (req.method !== 'GET' && req.headers['x-ot-request'] !== '1') throw new HttpError(403, 'Request rejected.');
      const user = userFromToken(db, readCookie(req));
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = r.re.exec(pathname);
        if (!m) continue;
        const params = {};
        r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
        if (r.perm !== 'public' && r.perm !== null) need(user, r.perm);
        const body = req.method === 'POST' || req.method === 'PUT' ? (r.raw ? null : await readJson(req)) : null;
        const out = await r.handler({ req, res, user, params, body, url });
        if (out && out.file) {
          send(res, 200, out.file, { 'Content-Type': out.type, 'Content-Disposition': `attachment; filename="${out.name}"` });
        } else {
          send(res, 200, out);
        }
        return;
      }
      throw new HttpError(404, 'Not found.');
    } catch (err) {
      const status = err.status || 500;
      if (status === 500) console.error(err);
      send(res, status, { error: status === 500 ? 'Unexpected server error.' : err.message, issues: err.issues, current: err.current });
    }
  };
}
