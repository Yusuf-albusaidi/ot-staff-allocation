// Builds the picture of one day: who is working (with which effective duty
// code) and which rooms are active with which specialty.

import { DEFAULT_SETTINGS, teamMatch } from './defaults.js';
import { buildDisplayNames } from './names.js';

export const DUTY_SECTIONS = {
  SL: 'sick', R: 'course', C: 'comp', Q: 'comp', L: 'excluded', ML: 'excluded', '/': 'off', '': 'off',
};
export const KNOWN_CODES = ['D', 'E', 'N', 'd', 'n', 'L', 'ML', 'SL', 'R', 'C', 'Q'];

export function weekdayOf(date) {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

export function sectionFor(code, settings) {
  const c = code === null || code === undefined ? '' : String(code);
  const shift = (settings.shiftSections || DEFAULT_SETTINGS.shiftSections)[c];
  if (shift) return shift;
  if (Object.prototype.hasOwnProperty.call(DUTY_SECTIONS, c)) return DUTY_SECTIONS[c];
  if (c === '-') return 'off';
  return 'review'; // unknown code: needs manual review
}

export function staffNumber(staffId) {
  const n = parseInt(String(staffId).replace(/\D/g, ''), 10);
  return Number.isFinite(n) ? n : Number.MAX_SAFE_INTEGER;
}

export function isSenior(staff, settings) {
  if (staff.seniority === 'senior') return true;
  if (staff.seniority === 'junior') return false;
  const t = settings.seniority && Number(settings.seniority.thresholdId);
  if (!t) return false;
  return staffNumber(staff.staffId) < t;
}

/** Lower rank = more senior. Overrides move a person to the front/back group. */
export function seniorityRank(staff, settings) {
  const base = staffNumber(staff.staffId);
  return isSenior(staff, settings) ? base : 1e9 + base;
}

/** Nursing specialty for a team: the best (longest) matching entry; undefined when none. */
export function lookupTeam(map, team) {
  if (!team) return null;
  let best;
  let bestScore = 0;
  for (const [t, spec] of Object.entries(map || {})) {
    const sc = teamMatch(t, team);
    if (sc > bestScore) { best = spec; bestScore = sc; }
  }
  return bestScore ? best || null : undefined;
}

const areaKey = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const NO_LIST = /^\s*(closed|no list)\s*$/i;

/** Weekend / holiday layout: no rooms, only who is on duty per shift and who leads it. */
export function isWeekendLayout(date, settings, alloc = {}) {
  if (alloc.layout === 'weekend') return true;
  if (alloc.layout === 'weekday') return false;
  return (settings.weekendDays ?? [5, 6]).includes(weekdayOf(date));
}

export function resolveRooms(date, settings, alloc = {}) {
  const rooms = resolveWeekdayRooms(date, settings, alloc);
  if (!isWeekendLayout(date, settings, alloc)) return rooms;
  return rooms.map((r) => ({ ...r, active: false, inactiveReason: 'Weekend / holiday layout: no room distribution' }));
}

function resolveWeekdayRooms(date, settings, alloc) {
  const wd = weekdayOf(date);
  const overrides = alloc.roomOverrides || {};
  const closures = (settings.teamClosures || []).filter((c) => c.date === date);
  return (settings.rooms || []).map((room) => {
    const o = overrides[room.id] || {};
    const planned = settings.roomSchedule && settings.roomSchedule[room.id] ? settings.roomSchedule[room.id][wd] || null : null;
    const plannedClosed = !!planned && NO_LIST.test(planned);
    const scheduled = plannedClosed ? null : planned;
    const team = o.team !== undefined ? o.team || null : scheduled;
    let active = room.active !== false && (!room.activeDays || room.activeDays.includes(wd));
    let reason = active ? null : room.active === false ? 'Room deactivated in settings' : 'Not a working day for this room';
    if (active && plannedClosed && o.team === undefined) {
      active = false;
      reason = `${planned.trim()} in the weekly timetable`;
    }
    if (active && room.listOnly && !team) {
      active = false; // e.g. MRI: only on days with a list
      reason = 'No list today';
    }
    const closedBy = team && closures.find((c) => teamMatch(c.team, team));
    if (active && closedBy) {
      active = false;
      reason = `${closedBy.team} closed on this date`;
    } else if (active && closures.some((c) => areaKey(c.team) === areaKey(room.name) || areaKey(c.team) === areaKey(room.id))) {
      active = false; // a closure naming the area itself, e.g. "MRI"
      reason = `${room.name} closed on this date`;
    }
    if (o.active !== undefined) {
      active = !!o.active;
      reason = active ? null : 'Closed for this day';
    }
    const carmDays = (settings.carmSchedule || {})[room.id] || [];
    const carm = o.carm !== undefined ? !!o.carm : carmDays.includes(wd);
    const places = Math.max(1, Number(o.places ?? room.places) || 1);
    const common = { team, active, inactiveReason: reason, carm, places, dayOverride: !!overrides[room.id] };
    if (o.noStaff) {
      // changed for the day: an outside team (e.g. IR) uses the room with its own staff
      return { ...room, ...common, specialty: null, anySpecialty: false, teamUnmapped: false, noStaff: true, autoFill: false };
    }
    if (o.anySpecialty) {
      // changed for the day to an open room: any specialty
      return { ...room, ...common, specialty: null, anySpecialty: true, teamUnmapped: false };
    }
    let specialty = o.specialty !== undefined ? o.specialty : null;
    let anySpecialty = !!room.anySpecialty;
    let teamUnmapped = false;
    let noStaff = false; // e.g. the IR team using a theatre with its own staff
    if (!specialty && team && room.kind === 'or') {
      const sp = lookupTeam(settings.teamSpecialty, team);
      if (sp === undefined) teamUnmapped = true;
      else if (sp === '*') anySpecialty = true;
      else if (sp === '-') noStaff = true;
      else specialty = sp || null;
    }
    if (!specialty && !(team && (anySpecialty || noStaff) && !room.anySpecialty)) specialty = room.specialty || null;
    if (noStaff) return { ...room, ...common, specialty: null, anySpecialty: false, teamUnmapped: false, noStaff: true, autoFill: false };
    return { ...room, ...common, specialty, anySpecialty, teamUnmapped };
  });
}

/** New staff to OT: in orientation from the start date for `months` months (default 3). */
export function inOrientation(start, date, months = 3) {
  if (!start || !/^\d{4}-\d{2}-\d{2}$/.test(start) || date < start) return false;
  const [y, m, d] = start.split('-').map(Number);
  const end = new Date(Date.UTC(y, m - 1 + Number(months || 3), d)).toISOString().slice(0, 10);
  return date < end;
}

/**
 * @param {object} p
 * @param {string} p.date
 * @param {object} p.settings
 * @param {Array} p.directory  staff records
 * @param {Object<string,{code:string, rosterId?:number}>} p.duties  roster codes for this date
 * @param {object} [p.alloc]   allocation document for this date
 */
export function buildDay({ date, settings, directory, duties, alloc = {} }) {
  const dir = new Map(directory.map((s) => [s.staffId, s]));
  const overrides = alloc.dutyOverrides || {};
  const ids = new Set([...Object.keys(duties || {}), ...Object.keys(overrides)]);
  const people = [];
  for (const id of ids) {
    const s = dir.get(id);
    if (!s) continue;
    if (s.active === false && !overrides[id]) continue;
    const rosterCode = duties[id] ? duties[id].code : null;
    const ov = overrides[id];
    const code = ov ? ov.code : rosterCode;
    const section = sectionFor(code, settings);
    people.push({
      staffId: id,
      fullName: s.fullName,
      customName: s.displayName || null,
      category: s.category || 'unknown',
      specialty: s.specialty || null,
      senior: isSenior(s, settings),
      rank: seniorityRank(s, settings),
      verified: s.verified !== false,
      orientee: inOrientation(s.orientationStart, date, settings.orientationMonths ?? 3),
      inactive: s.active === false,
      rosterCode,
      rosterConflict: duties[id] && duties[id].conflict ? duties[id].conflict : null,
      code,
      overridden: !!ov,
      overrideReason: ov ? ov.reason || '' : '',
      section,
      available: section === 'morning' || section === 'evening' || section === 'night',
    });
  }
  // display names are unique among everyone who can appear on this day's sheet
  const visible = people.filter((p) => p.section !== 'excluded' && p.section !== 'off');
  const names = buildDisplayNames(visible.map((p) => ({ staffId: p.staffId, fullName: p.fullName, displayName: p.customName })));
  for (const p of people) p.displayName = names.get(p.staffId) || p.fullName;
  people.sort((a, b) => a.rank - b.rank || a.staffId.localeCompare(b.staffId));
  return { date, weekday: weekdayOf(date), weekend: isWeekendLayout(date, settings, alloc), people, rooms: resolveRooms(date, settings, alloc) };
}
