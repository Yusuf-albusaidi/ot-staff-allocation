// Authentication: scrypt password hashes, random session tokens (only their
// SHA-256 is stored), HttpOnly SameSite=Strict cookies, login throttling.
import crypto from 'node:crypto';
import { now } from './db.js';

export const ROLES = ['admin', 'team_leader', 'viewer'];
const SESSION_HOURS = Number(process.env.OT_SESSION_HOURS || 12);
const COOKIE = 'ot_session';

export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$8$1$${salt.toString('base64')}$${key.toString('base64')}`;
}

export function verifyPassword(password, stored) {
  try {
    const [alg, N, r, p, salt, key] = String(stored).split('$');
    if (alg !== 'scrypt') return false;
    const expected = Buffer.from(key, 'base64');
    const got = crypto.scryptSync(password, Buffer.from(salt, 'base64'), expected.length, { N: Number(N), r: Number(r), p: Number(p) });
    return crypto.timingSafeEqual(expected, got);
  } catch {
    return false;
  }
}

export function passwordProblem(pw) {
  if (typeof pw !== 'string' || pw.length < 10) return 'Password must be at least 10 characters.';
  if (pw.length > 200) return 'Password is too long.';
  return null;
}

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

export function createSession(db, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + SESSION_HOURS * 3600e3).toISOString();
  db.prepare('INSERT INTO sessions(token_hash, user_id, created_at, expires_at) VALUES (?,?,?,?)').run(sha(token), userId, now(), expires);
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now());
  return { token, expires };
}

export function destroySession(db, token) {
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha(token));
}

export function userFromToken(db, token) {
  if (!token) return null;
  const row = db.prepare(`SELECT u.id, u.username, u.display_name, u.role, u.active, s.expires_at
    FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`).get(sha(token));
  if (!row || !row.active || row.expires_at < now()) return null;
  return { id: row.id, username: row.username, displayName: row.display_name || row.username, role: row.role };
}

export function readCookie(req, name = COOKIE) {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

export function sessionCookie(token, expires, secure) {
  const attrs = [`${COOKIE}=${encodeURIComponent(token)}`, 'Path=/', 'HttpOnly', 'SameSite=Strict', `Expires=${new Date(expires).toUTCString()}`];
  if (secure) attrs.push('Secure');
  return attrs.join('; ');
}

export function clearCookie(secure) {
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Expires=Thu, 01 Jan 1970 00:00:00 GMT${secure ? '; Secure' : ''}`;
}

// --- login throttling (per username and per address) -------------------------
const failures = new Map();
const WINDOW = 15 * 60e3;
// 5 failures lock one username; an address (many hospital PCs can share one
// behind NAT) is only locked after many more, so one person cannot lock out everyone.
const maxFor = (key) => (key.startsWith('ip:') ? 50 : 5);

export function loginBlocked(keys) {
  const t = Date.now();
  return keys.some((k) => {
    const f = failures.get(k);
    return f && t - f.first < WINDOW && f.count >= maxFor(k);
  });
}
export function recordLoginFailure(keys) {
  const t = Date.now();
  for (const k of keys) {
    const f = failures.get(k);
    if (!f || t - f.first > WINDOW) failures.set(k, { first: t, count: 1 });
    else f.count++;
  }
}
export function clearLoginFailures(keys) {
  for (const k of keys) failures.delete(k);
}

// --- permissions --------------------------------------------------------------
const PERMS = {
  admin: ['view', 'view_drafts', 'edit_allocation', 'publish', 'upload_roster', 'confirm_roster', 'manage_staff', 'manage_settings', 'manage_users', 'view_audit', 'restore_version', 'edit_past'],
  team_leader: ['view', 'view_drafts', 'edit_allocation', 'publish', 'upload_roster', 'confirm_roster', 'view_staff'],
  viewer: ['view'],
};
PERMS.admin.push('view_staff');

export function can(user, perm) {
  return !!user && (PERMS[user.role] || []).includes(perm);
}
export function permissionsOf(user) {
  return user ? [...(PERMS[user.role] || [])] : [];
}
