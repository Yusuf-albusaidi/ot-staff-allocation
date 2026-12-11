// Synthetic test data (invented names and IDs; no hospital data).
import { DEFAULT_SETTINGS } from '../shared/defaults.js';

export function settings(overrides = {}) {
  const s = structuredClone(DEFAULT_SETTINGS);
  s.roomSchedule = {};
  s.rooms = s.rooms.map((r) => ({ ...r }));
  for (const f of Object.values(s.fixed)) f.staffIds = [];
  delete s.fixed.SSN.fallback; // tested on its own in rules.test.js
  return Object.assign(s, overrides);
}

let n = 0;
/** make a staff record; id < 13000 (up to 12999) is senior under the default threshold */
export function staff(id, category, specialty = null, name = null) {
  n++;
  return { staffId: String(id), fullName: name || `Test${n} Person${n}`, category, specialty, active: true, verified: true };
}

export const room = (s, id) => s.rooms.find((r) => r.id === id);

/** open only the given ORs, each with a specialty (others closed) */
export function onlyRooms(s, specs) {
  for (const r of s.rooms) {
    if (r.kind === 'or') r.active = false;
  }
  for (const [id, spec] of Object.entries(specs)) {
    const r = room(s, id);
    r.active = true;
    r.activeDays = [0, 1, 2, 3, 4, 5, 6];
    r.specialty = spec;
    r.anySpecialty = false;
  }
  return s;
}

export const SUNDAY = '2026-12-13';
