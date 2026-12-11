// Data access: settings, staff directory, rosters, allocations and history.
import { DEFAULT_SETTINGS } from '../shared/defaults.js';
import { firstName } from '../shared/names.js';
import { buildDay } from '../shared/day.js';
import { validateDay } from '../shared/validate.js';
import { placements } from '../shared/engine.js';
import { tx, now, audit } from './db.js';

// ---------------------------------------------------------------- settings ---
export function getStoredSettings(db) {
  const out = structuredClone(DEFAULT_SETTINGS);
  for (const row of db.prepare('SELECT key, value FROM settings').all()) {
    try {
      out[row.key] = JSON.parse(row.value);
      // fixed posts added in a later version appear even when the posts were saved before
      if (row.key === 'fixed' && out.fixed && typeof out.fixed === 'object') {
        for (const [k, f] of Object.entries(DEFAULT_SETTINGS.fixed)) if (!(k in out.fixed)) out.fixed[k] = structuredClone(f);
      }
    } catch {
      /* ignore a damaged value, keep the default */
    }
  }
  return out;
}

/** Settings with designated staff names resolved to staff IDs where unambiguous. */
export function getSettings(db) {
  const s = getStoredSettings(db);
  const staff = listStaff(db).filter((x) => x.active);
  for (const f of Object.values(s.fixed || {})) {
    f.resolved = [];
    if ((f.staffIds || []).length || !(f.hints || []).length) continue;
    const ids = [];
    for (const hint of f.hints) {
      const matches = staff.filter((x) => nameMatchesHint(x.fullName, hint) && (!f.categories || f.categories.includes(x.category)));
      if (matches.length === 1) {
        ids.push(matches[0].staffId);
        f.resolved.push({ hint, staffId: matches[0].staffId, fullName: matches[0].fullName });
      } else {
        f.resolved.push({ hint, staffId: null, matches: matches.length });
      }
    }
    f.staffIds = ids;
  }
  // orderlies named to work in main OT although their duty code is a minor OT one
  const ou = s.orderlyUnits;
  if (ou && typeof ou === 'object') {
    const ids = new Set(ou.mainStaffIds || []);
    ou.resolved = [];
    for (const hint of ou.mainHints || []) {
      const matches = staff.filter((x) => x.category === 'orderly' && nameMatchesHint(x.fullName, hint));
      if (matches.length === 1) ids.add(matches[0].staffId);
      ou.resolved.push(matches.length === 1 ? { hint, staffId: matches[0].staffId, fullName: matches[0].fullName } : { hint, staffId: null, matches: matches.length });
    }
    ou.mainIds = [...ids];
  }
  return s;
}

/** One word: the first name. Several words: all of them appear in the full name ("Ahmed Al Hanawi"). */
// Mohammed / Mohammad / Muhammad / Mohamed … are one name for matching
const sameSpelling = (t) => String(t || '').toLowerCase().replace(/\bm[ou]h[ae]mm?[ae]d\b/g, 'mohammed');

export function nameMatchesHint(fullName, hint) {
  const words = sameSpelling(hint).split(/[\s.]+/).filter(Boolean);
  if (!words.length) return false;
  if (words.length === 1) return sameSpelling(firstName(fullName)) === words[0];
  const flat = sameSpelling(fullName).replace(/[^a-z\u0600-\u06ff]/g, '');
  const parts = sameSpelling(fullName).split(/[\s-]+/);
  return parts[0] === words[0] && words.every((w) => flat.includes(w.replace(/[^a-z\u0600-\u06ff]/g, '')));
}

const SETTINGS_KEYS = Object.keys(DEFAULT_SETTINGS);

export function saveSettings(db, patch, username) {
  const changed = [];
  const before = getStoredSettings(db);
  const detail = {};
  tx(db, () => {
    for (const [k, v] of Object.entries(patch || {})) {
      if (!SETTINGS_KEYS.includes(k)) continue;
      const json = JSON.stringify(v);
      if (JSON.stringify(before[k]) === json) continue; // unchanged: nothing to store or log
      detail[k] = { before: before[k], after: v };
      db.prepare('INSERT INTO settings(key, value, updated_at, updated_by) VALUES (?,?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at, updated_by=excluded.updated_by')
        .run(k, json, now(), username);
      changed.push(k);
    }
    if (changed.length) audit(db, username, 'settings.update', 'settings', changed.join(','), { keys: changed, changes: detail });
  });
  return changed;
}

// ------------------------------------------------------------------- staff ---
const staffRow = (r) => ({
  staffId: r.staff_id, fullName: r.full_name, displayName: r.display_name, category: r.category, specialty: r.specialty,
  rosterDepartment: r.roster_department, seniority: r.seniority, active: !!r.active, verified: !!r.verified,
  fixedAssignment: r.fixed_assignment, notes: r.notes, orientationStart: r.orientation_start || null, createdAt: r.created_at, updatedAt: r.updated_at,
});

export function listStaff(db) {
  return db.prepare('SELECT * FROM staff ORDER BY CAST(staff_id AS INTEGER), staff_id').all().map(staffRow);
}
export function getStaff(db, id) {
  const r = db.prepare('SELECT * FROM staff WHERE staff_id = ?').get(id);
  return r ? staffRow(r) : null;
}

const STAFF_FIELDS = { fullName: 'full_name', displayName: 'display_name', category: 'category', specialty: 'specialty', seniority: 'seniority', active: 'active', verified: 'verified', fixedAssignment: 'fixed_assignment', notes: 'notes', orientationStart: 'orientation_start' };
export const CATEGORIES = ['ot_nurse', 'ot_admin', 'anaesthesia', 'mot', 'orderly', 'unknown'];

export function cleanStaffPatch(p) {
  const out = {};
  for (const k of Object.keys(STAFF_FIELDS)) {
    if (!(k in (p || {}))) continue;
    let v = p[k];
    if (k === 'active' || k === 'verified') v = v ? 1 : 0;
    else if (k === 'seniority') v = v === 'senior' || v === 'junior' ? v : null;
    else if (k === 'orientationStart') {
      v = v ? String(v).trim() : null;
      if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw httpError(400, 'Orientation start must be a date (YYYY-MM-DD).');
    }
    else if (k === 'category') {
      if (!CATEGORIES.includes(v)) throw httpError(400, `Unknown category "${v}".`);
    } else v = v === null || v === undefined ? null : String(v).trim().slice(0, 200) || null;
    if (k === 'fullName' && !v) throw httpError(400, 'Full name is required.');
    out[k] = v;
  }
  return out;
}

export function upsertStaff(db, staffId, patch, username, { create = false } = {}) {
  const clean = cleanStaffPatch(patch);
  const before = getStaff(db, staffId);
  if (create && before) throw httpError(409, `Staff ID ${staffId} already exists.`);
  if (!create && !before) throw httpError(404, 'Staff member not found.');
  if (create) {
    if (!/^[A-Za-z0-9-]{1,20}$/.test(staffId)) throw httpError(400, 'Staff ID must be letters/digits.');
    if (!clean.fullName) throw httpError(400, 'Full name is required.');
    db.prepare('INSERT INTO staff(staff_id, full_name, category, created_at, updated_at, verified) VALUES (?,?,?,?,?,1)').run(staffId, clean.fullName, clean.category || 'unknown', now(), now());
  }
  const sets = Object.keys(clean).map((k) => `${STAFF_FIELDS[k]} = ?`);
  if (sets.length) db.prepare(`UPDATE staff SET ${sets.join(', ')}, updated_at = ? WHERE staff_id = ?`).run(...Object.values(clean), now(), staffId);
  const after = getStaff(db, staffId);
  audit(db, username, create ? 'staff.create' : 'staff.update', 'staff', staffId, { before, after });
  return after;
}

// ----------------------------------------------------------------- rosters ---
export function rosterSummary(r) {
  return {
    id: r.id, fileName: r.file_name, title: r.title, periodStart: r.period_start, periodEnd: r.period_end, status: r.status,
    staffCount: r.staff_count, uploadedBy: r.uploaded_by, uploadedAt: r.uploaded_at, confirmedBy: r.confirmed_by, confirmedAt: r.confirmed_at,
  };
}

export function listRosters(db) {
  return db.prepare("SELECT * FROM rosters WHERE status != 'discarded' ORDER BY period_start DESC, id DESC").all().map(rosterSummary);
}

export function getRoster(db, id) {
  const r = db.prepare('SELECT * FROM rosters WHERE id = ?').get(id);
  if (!r) return null;
  return { ...rosterSummary(r), parse: JSON.parse(r.parse_json), storedFile: r.stored_file };
}

export function findActiveByHash(db, hash) {
  return db.prepare("SELECT * FROM rosters WHERE file_hash = ? AND status IN ('preview','confirmed')").get(hash);
}

/** Confirmed rosters with the same title whose period overlaps (they would be replaced). */
export function overlappingRosters(db, title, start, end, exceptId = -1) {
  return db.prepare("SELECT * FROM rosters WHERE status = 'confirmed' AND id != ? AND COALESCE(title,'') = COALESCE(?, '') AND period_start <= ? AND period_end >= ?")
    .all(exceptId, title, end, start).map(rosterSummary);
}

export function insertPreview(db, parse, { fileName, storedFile, username }) {
  const info = db.prepare(`INSERT INTO rosters(file_hash, file_name, stored_file, title, period_start, period_end, status, parse_json, staff_count, uploaded_by, uploaded_at)
    VALUES (?,?,?,?,?,?, 'preview', ?,?,?,?)`).run(parse.fileHash, fileName, storedFile, parse.rosterTitle, parse.periodStart, parse.periodEnd, JSON.stringify(parse), parse.staff.length, username, now());
  audit(db, username, 'roster.upload', 'roster', info.lastInsertRowid, { fileName, period: [parse.periodStart, parse.periodEnd], staff: parse.staff.length, issues: parse.issues.length });
  return Number(info.lastInsertRowid);
}

/**
 * Confirm a previewed roster: store its duties, register new staff (unverified),
 * and supersede an earlier confirmed version of the same roster.
 * @param {object} choices { groupCategories: {groupIndex: category}, excludeStaff: [ids] }
 */
export function confirmRoster(db, id, choices, username) {
  const r = getRoster(db, id);
  if (!r) throw httpError(404, 'Roster not found.');
  if (r.status !== 'preview') throw httpError(409, `Roster is already ${r.status}.`);
  const parse = r.parse;
  if (!parse.ok) throw httpError(422, 'This roster has errors and cannot be confirmed. Upload a corrected file.');
  const cats = (choices && choices.groupCategories) || {};
  for (const v of Object.values(cats)) if (!CATEGORIES.includes(v)) throw httpError(400, `Unknown category "${v}".`);
  const exclude = new Set((choices && choices.excludeStaff) || []);
  const replaced = overlappingRosters(db, parse.rosterTitle, parse.periodStart, parse.periodEnd, id);
  const result = { newStaff: [], updatedStaff: 0, duties: 0, superseded: replaced.map((x) => x.id) };
  tx(db, () => {
    for (const old of replaced) db.prepare("UPDATE rosters SET status = 'superseded' WHERE id = ?").run(old.id);
    const ins = db.prepare('INSERT OR REPLACE INTO roster_duties(roster_id, staff_id, date, code) VALUES (?,?,?,?)');
    for (const s of parse.staff) {
      if (exclude.has(s.staffId)) continue;
      const category = cats[s.groupIndex] || s.category || 'unknown';
      const existing = getStaff(db, s.staffId);
      if (!existing) {
        db.prepare(`INSERT INTO staff(staff_id, full_name, category, specialty, roster_department, active, verified, created_at, updated_at)
          VALUES (?,?,?,?,?,1,0,?,?)`).run(s.staffId, s.fullName, category, s.department, s.department, now(), now());
        result.newStaff.push(s.staffId);
      } else {
        db.prepare('UPDATE staff SET roster_department = ?, category = CASE WHEN category = \'unknown\' THEN ? ELSE category END, full_name = CASE WHEN verified = 0 THEN ? ELSE full_name END, updated_at = ? WHERE staff_id = ?')
          .run(s.department, category, s.fullName, now(), s.staffId);
        result.updatedStaff++;
      }
      for (const [date, code] of Object.entries(s.duties)) {
        if (!code) continue;
        ins.run(id, s.staffId, date, code);
        result.duties++;
      }
    }
    db.prepare("UPDATE rosters SET status = 'confirmed', confirmed_by = ?, confirmed_at = ? WHERE id = ?").run(username, now(), id);
    audit(db, username, 'roster.confirm', 'roster', id, { ...result, excluded: [...exclude], groupCategories: cats });
  });
  return result;
}

export function setRosterStatus(db, id, status, username) {
  const r = getRoster(db, id);
  if (!r) throw httpError(404, 'Roster not found.');
  if (status === 'discarded' && r.status !== 'preview') throw httpError(409, 'Only a roster in preview can be discarded.');
  if (status === 'withdrawn' && r.status !== 'confirmed') throw httpError(409, 'Only a confirmed roster can be withdrawn.');
  db.prepare('UPDATE rosters SET status = ? WHERE id = ?').run(status, id);
  audit(db, username, `roster.${status}`, 'roster', id, { title: r.title, period: [r.periodStart, r.periodEnd] });
}

/** Roster duty codes for one date across all confirmed rosters (latest wins, disagreement reported). */
export function dutiesForDate(db, date) {
  const rows = db.prepare(`SELECT d.staff_id, d.code, r.id AS roster_id, r.title FROM roster_duties d JOIN rosters r ON r.id = d.roster_id
    WHERE d.date = ? AND r.status = 'confirmed' ORDER BY r.confirmed_at, r.id`).all(date);
  const out = {};
  for (const row of rows) {
    const prev = out[row.staff_id];
    if (prev && prev.code !== row.code) {
      out[row.staff_id] = { code: row.code, rosterId: row.roster_id, conflict: `${prev.title || `roster ${prev.rosterId}`}: ${prev.code}; ${row.title || `roster ${row.roster_id}`}: ${row.code}` };
    } else {
      out[row.staff_id] = { code: row.code, rosterId: row.roster_id, title: row.title, conflict: prev ? prev.conflict : undefined };
    }
  }
  return out;
}

export function confirmedPeriods(db) {
  return db.prepare("SELECT id, title, period_start AS start, period_end AS end FROM rosters WHERE status = 'confirmed' ORDER BY period_start").all();
}

// ------------------------------------------------------------- allocations ---
export function emptyAllocation() {
  return { assignments: {}, dutyOverrides: {}, roomOverrides: {}, acknowledgements: {} };
}

export function getAllocation(db, date) {
  const r = db.prepare('SELECT * FROM allocations WHERE date = ?').get(date);
  if (!r) return { date, status: null, version: 0, data: emptyAllocation() };
  return { date, status: r.status, version: r.version, data: { ...emptyAllocation(), ...JSON.parse(r.data) }, updatedBy: r.updated_by, updatedAt: r.updated_at, publishedBy: r.published_by, publishedAt: r.published_at };
}

export function dayContext(db, date, allocData) {
  const settings = getSettings(db);
  const alloc = allocData || getAllocation(db, date).data;
  const day = buildDay({ date, settings, directory: listStaff(db), duties: dutiesForDate(db, date), alloc });
  const validation = validateDay(day, alloc, settings);
  return { settings, day, alloc, validation };
}

const ALLOWED_DATA_KEYS = ['assignments', 'dutyOverrides', 'roomOverrides', 'acknowledgements', 'notes'];

export function sanitizeAllocation(data) {
  const out = emptyAllocation();
  for (const k of ALLOWED_DATA_KEYS) if (data && data[k] && typeof data[k] === 'object') out[k] = data[k];
  if (data && typeof data.notes === 'string') out.notes = data.notes.slice(0, 2000);
  const A = {};
  for (const [id, a] of Object.entries(out.assignments)) {
    if (!a || typeof a.area !== 'string' || typeof a.role !== 'string') continue;
    A[String(id)] = {
      area: a.area.slice(0, 40), role: a.role.slice(0, 10), manual: !!a.manual, order: Number(a.order) || 0,
      ...(a.post ? { post: String(a.post).slice(0, 60) } : {}), ...(a.fixed ? { fixed: typeof a.fixed === 'string' ? a.fixed.slice(0, 40) : true } : {}), ...(a.autoExtra ? { autoExtra: true } : {}),
    };
    // second places are only ever made by hand: keep them manual, distinct and limited
    if (Array.isArray(a.also)) {
      const seen = new Set([A[String(id)].area]);
      const also = [];
      for (const x of a.also.slice(0, 3)) {
        if (!x || typeof x.area !== 'string' || typeof x.role !== 'string' || seen.has(x.area)) continue;
        seen.add(x.area);
        also.push({ area: x.area.slice(0, 40), role: x.role.slice(0, 10), order: Number(x.order) || 0, ...(x.shift ? { shift: true } : {}) });
      }
      // the evening lead of a 12-hour day senior is made by Generate: it stays automatic
      if (also.length) Object.assign(A[String(id)], { also, manual: A[String(id)].manual || also.some((x) => !x.shift) });
    }
  }
  out.assignments = A;
  if (data && (data.layout === 'weekend' || data.layout === 'weekday')) out.layout = data.layout;
  const D = {};
  for (const [id, o] of Object.entries(out.dutyOverrides)) {
    if (!o || typeof o.code !== 'string') continue;
    D[String(id)] = { code: o.code.slice(0, 4), reason: String(o.reason || '').slice(0, 200), by: o.by || null, at: o.at || null };
  }
  out.dutyOverrides = D;
  return out;
}

/**
 * Save (draft) or publish an allocation with optimistic concurrency.
 * action: 'draft' | 'publish' | 'unpublish'
 */
export function saveAllocation(db, date, { baseVersion, data, action = 'draft', note }, user) {
  const current = getAllocation(db, date);
  if (Number(baseVersion) !== current.version) {
    const when = current.updatedAt ? `${current.updatedAt.slice(0, 16).replace('T', ' ')} UTC` : 'an earlier time';
    const err = httpError(409, `This allocation was changed by ${current.updatedBy || 'another user'} at ${when} (version ${current.version}; you edited version ${baseVersion}). Reload to see their changes before saving.`);
    err.current = { version: current.version, updatedBy: current.updatedBy, updatedAt: current.updatedAt };
    throw err;
  }
  const clean = sanitizeAllocation(data);
  // extra places on a list (e.g. a second person in MRI) are an administrator decision
  if (user.role !== 'admin') {
    const before = current.data.roomOverrides || {};
    for (const id of new Set([...Object.keys(before), ...Object.keys(clean.roomOverrides || {})])) {
      const a = before[id] ? before[id].places : undefined;
      const b = clean.roomOverrides && clean.roomOverrides[id] ? clean.roomOverrides[id].places : undefined;
      if (a !== b) throw httpError(403, 'Only an administrator can change the number of places of a list.');
    }
  }
  // stamp acknowledgements and duty overrides with who/when
  const prevAcks = current.data.acknowledgements || {};
  for (const [k, v] of Object.entries(clean.acknowledgements)) {
    clean.acknowledgements[k] = prevAcks[k] && prevAcks[k].by ? prevAcks[k] : { by: user.username, at: now(), message: v && v.message ? String(v.message).slice(0, 300) : '' };
  }
  for (const [id, o] of Object.entries(clean.dutyOverrides)) {
    const prev = current.data.dutyOverrides[id];
    clean.dutyOverrides[id] = prev && prev.code === o.code && prev.by ? { ...o, by: prev.by, at: prev.at } : { ...o, by: user.username, at: now() };
  }
  const { validation } = dayContext(db, date, clean);
  let status = current.status || 'draft';
  if (action === 'publish') {
    const critical = validation.issues.filter((i) => i.severity === 'critical');
    if (critical.length) {
      const err = httpError(422, `Cannot publish: ${critical.length} conflict(s) must be corrected first.`);
      err.issues = critical;
      throw err;
    }
    const unacked = validation.issues.filter((i) => i.severity === 'shortage' && !clean.acknowledgements[i.key]);
    if (unacked.length) {
      const err = httpError(422, `Cannot publish: ${unacked.length} shortage/warning item(s) need acknowledgement.`);
      err.issues = unacked;
      throw err;
    }
    status = 'final';
  } else {
    // saving changes to a published sheet turns it back into a draft until re-published
    status = 'draft';
  }
  // only keep acknowledgements that still match a current issue
  const liveKeys = new Set(validation.issues.map((i) => i.key));
  for (const k of Object.keys(clean.acknowledgements)) if (!liveKeys.has(k)) delete clean.acknowledgements[k];

  const version = current.version + 1;
  const ts = now();
  tx(db, () => {
    const json = JSON.stringify(clean);
    if (current.version === 0) {
      db.prepare('INSERT INTO allocations(date, status, version, data, updated_by, updated_at, published_by, published_at) VALUES (?,?,?,?,?,?,?,?)')
        .run(date, status, version, json, user.username, ts, status === 'final' ? user.username : null, status === 'final' ? ts : null);
    } else {
      db.prepare('UPDATE allocations SET status = ?, version = ?, data = ?, updated_by = ?, updated_at = ?, published_by = ?, published_at = ? WHERE date = ? AND version = ?')
        .run(status, version, json, user.username, ts, status === 'final' ? user.username : current.publishedBy || null, status === 'final' ? ts : current.publishedAt || null, date, current.version);
    }
    db.prepare('INSERT INTO allocation_versions(date, version, status, data, saved_by, saved_at, note) VALUES (?,?,?,?,?,?,?)').run(date, version, status, json, user.username, ts, note ? String(note).slice(0, 300) : action);
    audit(db, user.username, `allocation.${action}`, 'allocation', date, { version, status, note: note ? String(note).slice(0, 300) : null, changes: diffAllocation(current.data, clean), summary: validation.summary });
  });
  return { ...getAllocation(db, date), validation };
}

const placeText = (a) => (a ? `${a.area}/${a.role}` : null);

/** What changed between two allocation documents, for the change log. */
export function diffAllocation(before = {}, after = {}) {
  const out = { moves: [], duties: [], rooms: [], acknowledged: [], unacknowledged: [] };
  const A0 = before.assignments || {};
  const A1 = after.assignments || {};
  for (const id of new Set([...Object.keys(A0), ...Object.keys(A1)])) {
    const a = A0[id];
    const b = A1[id];
    if (placeText(a) !== placeText(b)) out.moves.push({ staffId: id, from: placeText(a), to: placeText(b) });
    const s0 = (a && a.also ? a.also : []).map(placeText).sort().join(', ');
    const s1 = (b && b.also ? b.also : []).map(placeText).sort().join(', ');
    if (s0 !== s1) out.moves.push({ staffId: id, secondFrom: s0 || null, secondTo: s1 || null });
  }
  const D0 = before.dutyOverrides || {};
  const D1 = after.dutyOverrides || {};
  for (const id of new Set([...Object.keys(D0), ...Object.keys(D1)])) {
    const x = D0[id] ? D0[id].code : null;
    const y = D1[id] ? D1[id].code : null;
    if (x !== y) out.duties.push({ staffId: id, from: x, to: y, reason: D1[id] ? D1[id].reason || '' : 'roster duty restored' });
  }
  const R0 = before.roomOverrides || {};
  const R1 = after.roomOverrides || {};
  for (const id of new Set([...Object.keys(R0), ...Object.keys(R1)])) {
    if (JSON.stringify(R0[id] || null) !== JSON.stringify(R1[id] || null)) out.rooms.push({ room: id, from: R0[id] || null, to: R1[id] || null });
  }
  const K0 = before.acknowledgements || {};
  const K1 = after.acknowledgements || {};
  for (const k of Object.keys(K1)) if (!K0[k]) out.acknowledged.push({ key: k, message: K1[k].message || '' });
  for (const k of Object.keys(K0)) if (!K1[k]) out.unacknowledged.push(k);
  if ((before.layout || null) !== (after.layout || null)) out.layout = { from: before.layout || 'auto', to: after.layout || 'auto' };
  if ((before.notes || '') !== (after.notes || '')) out.notes = { from: before.notes || '', to: after.notes || '' };
  for (const k of Object.keys(out)) if (Array.isArray(out[k]) && out[k].length > 300) out[k] = { count: out[k].length };
  return out;
}

/** Where each person was placed on the days before `date` (for rotating staff between rooms). */
export function rotationHistory(db, date, days = 14) {
  const from = new Date(Date.parse(`${date}T00:00:00Z`) - days * 864e5).toISOString().slice(0, 10);
  const out = {};
  for (const row of db.prepare('SELECT date, data FROM allocations WHERE date >= ? AND date < ? ORDER BY date').all(from, date)) {
    let data;
    try { data = JSON.parse(row.data); } catch { continue; }
    for (const a of placements(data.assignments || {})) (out[a.staffId] ||= []).push({ date: row.date, area: a.area });
  }
  return out;
}

export function changeLog(db, date) {
  return db.prepare("SELECT id, at, username, action, detail FROM audit_log WHERE entity = 'allocation' AND entity_id = ? ORDER BY id DESC LIMIT 500").all(date)
    .map((r) => ({ ...r, detail: r.detail ? JSON.parse(r.detail) : null }));
}

export function listVersions(db, date) {
  return db.prepare('SELECT id, version, status, saved_by AS savedBy, saved_at AS savedAt, note FROM allocation_versions WHERE date = ? ORDER BY version DESC').all(date);
}

export function getVersion(db, date, id) {
  const r = db.prepare('SELECT * FROM allocation_versions WHERE date = ? AND id = ?').get(date, id);
  return r ? { ...r, data: JSON.parse(r.data) } : null;
}

export function listAllocations(db, { from, to, finalOnly }) {
  return db.prepare(`SELECT date, status, version, updated_by AS updatedBy, updated_at AS updatedAt, published_by AS publishedBy, published_at AS publishedAt
    FROM allocations WHERE date >= ? AND date <= ? ${finalOnly ? "AND status = 'final'" : ''} ORDER BY date DESC`).all(from || '0000', to || '9999');
}

export function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}
