// End-to-end API checks against an in-memory database (synthetic staff only).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { openDb, now } from '../server/db.js';
import { createApp } from '../server/app.js';
import { hashPassword } from '../server/auth.js';
import * as store from '../server/store.js';
import { buildDay } from '../shared/day.js';
import { generateAllocation } from '../shared/engine.js';
import { buildXlsx } from '../server/xlsx.js';

const DATE = '2030-01-06'; // a Sunday, safely in the future so it stays editable
let server, base, db;

function seed() {
  db = openDb(':memory:');
  const add = db.prepare('INSERT INTO users(username, display_name, role, password_hash, active, created_at, updated_at) VALUES (?,?,?,?,1,?,?)');
  for (const [u, role] of [['admin', 'admin'], ['leader', 'team_leader'], ['viewer', 'viewer']]) add.run(u, u, role, hashPassword(`${u}-password-1`), now(), now());
  const staff = [
    { staffId: '5001', fullName: 'Test Nurse One', department: 'ORTHO', category: 'ot_nurse', groupIndex: 0 },
    { staffId: '13001', fullName: 'Test Nurse Two', department: 'ORTHO', category: 'ot_nurse', groupIndex: 0 },
    { staffId: '7001', fullName: 'Test Anaes One', department: 'Anaesthesia', category: 'anaesthesia', groupIndex: 1 },
  ].map((s) => ({ ...s, duties: { [DATE]: 'D' }, flags: [], unknownCodes: [], emptyDates: [] }));
  const parse = { ok: true, fileHash: 'test', rosterTitle: 'Synthetic roster', periodStart: DATE, periodEnd: DATE, dates: [DATE], groups: [], staff, issues: [] };
  const id = store.insertPreview(db, parse, { fileName: 'synthetic.pdf', storedFile: null, username: 'admin' });
  store.confirmRoster(db, id, {}, 'admin');
}

async function call(method, path, { cookie, body, csrf = true, raw } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (csrf) headers['x-ot-request'] = '1';
  if (cookie) headers.cookie = cookie;
  const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const out = { status: res.status, headers: res.headers };
  out.body = raw ? Buffer.from(await res.arrayBuffer()) : await res.json().catch(() => null);
  return out;
}
async function login(u) {
  const r = await call('POST', '/api/login', { body: { username: u, password: `${u}-password-1` } });
  assert.equal(r.status, 200);
  return r.headers.get('set-cookie').split(';')[0];
}

before(async () => {
  seed();
  server = http.createServer(createApp(db));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test('requests need a session, and writes need the CSRF header', async () => {
  assert.equal((await call('GET', `/api/day/${DATE}`)).status, 401);
  assert.equal((await call('POST', '/api/login', { body: { username: 'admin', password: 'admin-password-1' }, csrf: false })).status, 403);
  assert.equal((await call('POST', '/api/login', { body: { username: 'admin', password: 'wrong-password' } })).status, 401);
  const cookie = await login('admin');
  assert.match(cookie, /^ot_session=/);
  const r = await fetch(`${base}/`);
  assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);
});

test('team leader saves a draft, conflicting saves are rejected, publish needs acknowledgements', async () => {
  const leader = await login('leader');
  const day = await call('GET', `/api/day/${DATE}`, { cookie: leader });
  assert.equal(day.status, 200);
  assert.equal(day.body.version, 0);
  assert.equal(day.body.people.length, 3);

  const built = buildDay({ date: DATE, settings: day.body.settings, directory: day.body.directory, duties: day.body.duties, alloc: {} });
  const { assignments } = generateAllocation(built, day.body.settings, {});
  const data = { assignments };
  const saved = await call('PUT', `/api/day/${DATE}`, { cookie: leader, body: { baseVersion: 0, data, action: 'draft' } });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.version, 1);

  const stale = await call('PUT', `/api/day/${DATE}`, { cookie: leader, body: { baseVersion: 0, data, action: 'draft' } });
  assert.equal(stale.status, 409);
  assert.match(stale.body.error, /changed by leader/);

  const noAck = await call('PUT', `/api/day/${DATE}`, { cookie: leader, body: { baseVersion: 1, data, action: 'publish' } });
  assert.equal(noAck.status, 422);
  assert.ok(noAck.body.issues.length > 0);
  assert.ok(noAck.body.issues.every((i) => i.severity === 'shortage'));

  const acknowledgements = Object.fromEntries(noAck.body.issues.map((i) => [i.key, { message: i.message }]));
  const pub = await call('PUT', `/api/day/${DATE}`, { cookie: leader, body: { baseVersion: 1, data: { ...data, acknowledgements }, action: 'publish' } });
  assert.equal(pub.status, 200, JSON.stringify(pub.body));
  assert.equal(pub.body.status, 'final');

  // a critical conflict blocks publishing: the same nurse cannot be placed while on a leave override
  const bad = { ...data, acknowledgements, dutyOverrides: { 5001: { code: 'L', reason: 'test' } } };
  const blocked = await call('PUT', `/api/day/${DATE}`, { cookie: leader, body: { baseVersion: 2, data: bad, action: 'publish' } });
  assert.equal(blocked.status, 422);
  assert.ok(blocked.body.issues.some((i) => i.severity === 'critical'));

  const versions = await call('GET', `/api/day/${DATE}/versions`, { cookie: leader });
  assert.equal(versions.body.versions.length, 2);
});

test('read-only users see only the published sheet, without roster internals', async () => {
  const viewer = await login('viewer');
  const day = await call('GET', `/api/day/${DATE}`, { cookie: viewer });
  assert.equal(day.status, 200);
  assert.equal(day.body.status, 'final');
  assert.equal(day.body.duties, undefined);
  assert.equal(day.body.directory, undefined);
  assert.equal(day.body.validation, null);
  assert.equal((await call('GET', '/api/staff', { cookie: viewer })).status, 403);
  assert.equal((await call('GET', '/api/rosters', { cookie: viewer })).status, 403);
  assert.equal((await call('PUT', `/api/day/${DATE}`, { cookie: viewer, body: { baseVersion: 2, data: {} } })).status, 403);
  const other = await call('GET', '/api/day/2030-01-07', { cookie: viewer });
  assert.equal(other.body.published, false);
  const xlsx = await call('GET', `/api/day/${DATE}/export.xlsx`, { cookie: viewer, raw: true });
  assert.equal(xlsx.status, 200);
  assert.equal(xlsx.body.subarray(0, 2).toString(), 'PK');
});

test('only administrators manage users and settings; the audit trail records actions', async () => {
  const leader = await login('leader');
  assert.equal((await call('GET', '/api/users', { cookie: leader })).status, 403);
  assert.equal((await call('PUT', '/api/settings', { cookie: leader, body: { settings: {} } })).status, 403);
  const admin = await login('admin');
  const audit = await call('GET', '/api/audit', { cookie: admin });
  assert.equal(audit.status, 200);
  const actions = new Set(audit.body.entries.map((e) => e.action));
  for (const a of ['login', 'login.failed', 'roster.upload', 'allocation.publish']) assert.ok(actions.has(a), `audit has ${a}`);
});

test('every change is logged with who made it: day change log and settings before/after', async () => {
  const leader = await login('leader');
  const log = await call('GET', `/api/day/${DATE}/log`, { cookie: leader });
  assert.equal(log.status, 200);
  const pub = log.body.entries.find((e) => e.action === 'allocation.publish');
  assert.equal(pub.username, 'leader');
  assert.ok(Array.isArray(pub.detail.changes.acknowledged));
  const first = log.body.entries.find((e) => e.action === 'allocation.draft' && e.detail.version === 1);
  assert.ok(first.detail.changes.moves.length > 0, 'moves are recorded');
  const viewer = await login('viewer');
  assert.equal((await call('GET', `/api/day/${DATE}/log`, { cookie: viewer })).status, 403);

  const admin = await login('admin');
  const s = await call('GET', '/api/settings', { cookie: admin });
  const rooms = s.body.settings.rooms.map((r) => (r.id === 'OR5' ? { ...r, specialty: 'Urology' } : r));
  assert.equal((await call('PUT', '/api/settings', { cookie: admin, body: { settings: { rooms } } })).status, 200);
  const audit = await call('GET', '/api/audit?q=settings.update', { cookie: admin });
  const entry = audit.body.entries[0];
  assert.equal(entry.username, 'admin');
  assert.deepEqual(entry.detail.keys, ['rooms']);
  assert.equal(entry.detail.changes.rooms.after.find((r) => r.id === 'OR5').specialty, 'Urology');
  assert.equal(entry.detail.changes.rooms.before.find((r) => r.id === 'OR5').specialty, null);
  // saving the same values again records nothing new
  await call('PUT', '/api/settings', { cookie: admin, body: { settings: { rooms } } });
  assert.equal((await call('GET', '/api/audit?q=settings.update', { cookie: admin })).body.entries.length, 1);
});

test('closed-rooms schedule upload is parsed for review (admin only)', async () => {
  const t = (v) => ({ v, style: {} });
  const buf = buildXlsx({ name: 'S', rows: [[t('Day/Date'), t('Sun 14 Jun')], [t('Room Closed /Team'), t('GS IV')]], merges: [], widths: [10, 10] });
  const send = (cookie) => fetch(`${base}/api/settings/closures/parse`, { method: 'POST', headers: { 'x-ot-request': '1', cookie }, body: buf });
  const admin = await login('admin');
  const r = await send(admin);
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.ok, true);
  assert.deepEqual(body.closures, [{ date: '2026-06-14', team: 'GS IV' }]);
  assert.equal((await send(await login('leader'))).status, 403);
  const bad = await call('PUT', '/api/settings', { cookie: admin, body: { settings: { teamClosures: [{ date: 'soon', team: 'x' }] } } });
  assert.equal(bad.status, 400);
});

test('only an administrator can add places to a list such as MRI', async () => {
  const leader = await login('leader');
  const day = await call('GET', `/api/day/${DATE}`, { cookie: leader });
  const data = { ...day.body.data, roomOverrides: { MRI: { places: 2 } } };
  const r = await call('PUT', `/api/day/${DATE}`, { cookie: leader, body: { baseVersion: day.body.version, data, action: 'draft' } });
  assert.equal(r.status, 403);
  const admin = await login('admin');
  const ok = await call('PUT', `/api/day/${DATE}`, { cookie: admin, body: { baseVersion: day.body.version, data, action: 'draft' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.data.roomOverrides.MRI.places, 2);
});

test('orientation start date is kept in the staff directory and marks the person on the day', async () => {
  const admin = await login('admin');
  const bad = await call('PUT', '/api/staff/13001', { cookie: admin, body: { orientationStart: 'next week' } });
  assert.equal(bad.status, 400);
  const ok = await call('PUT', '/api/staff/13001', { cookie: admin, body: { orientationStart: '2029-12-01' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.staff.orientationStart, '2029-12-01');
  const day = await call('GET', `/api/day/${DATE}`, { cookie: admin });
  assert.equal(day.body.people.find((p) => p.staffId === '13001').orientee, true, 'within 3 months of the start');
  assert.equal(day.body.people.find((p) => p.staffId === '5001').orientee, false);
  const later = await call('PUT', '/api/staff/13001', { cookie: admin, body: { orientationStart: '2029-09-01' } });
  assert.equal(later.status, 200);
  const day2 = await call('GET', `/api/day/${DATE}`, { cookie: admin });
  assert.equal(day2.body.people.find((p) => p.staffId === '13001').orientee, false, 'orientation over after 3 months');
});
