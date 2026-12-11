// Default configuration. Everything here is editable by an administrator in
// Settings. Values that are NOT confirmed by the hospital are listed in
// PENDING_CONFIRMATIONS and shown as a banner until an administrator confirms
// them. The weekly team plan for OR 2-10 is intentionally left empty because it
// has not been supplied yet.

import { SUMMER_2026_CLOSURES } from './schedules/summer2026.js';

export const AREA_KINDS = {
  or: { roles: ['tl', 'nurse', 'an'] },        // TL + nurses (max 3 OT nurses) + 1 anaesthesia
  endo: { roles: ['nurse', 'an'] },
  recovery: { roles: ['staff'] },
  single: { roles: ['staff'] },
  list: { roles: ['staff'] },
};

const OR_IDS = Array.from({ length: 13 }, (_, i) => i + 1);
const ALL_WEEK = [0, 1, 2, 3, 4, 5, 6];
const GYNAE = 'OBS/Gynae';

export const DEFAULT_ROOMS = [
  ...OR_IDS.map((n) => ({
    id: `OR${n}`, name: `OR ${n}`, section: 'main_ot', kind: 'or', floor: null, active: true,
    activeDays: [0, 1, 2, 3, 4], maxNurses: 3, minNurses: 2, needsAnaesthesia: true,
    specialty: null, anySpecialty: false, autoFill: true, priority: n,
  })).map((r) => (r.id === 'OR1'
    // OR 1 always takes emergency cases of any specialty
    ? { ...r, activeDays: ALL_WEEK, anySpecialty: true, note: 'Emergency cases, any specialty' }
    : r)),
  // the Emergency room is always the gynae emergency room
  // the Emergency room is always the gynae emergency room; gynae nurses go to DOT
  // first, and this room may be staffed from any specialty
  { id: 'EMERGENCY', name: 'Emergency', section: 'main_ot', kind: 'or', floor: null, active: true, activeDays: ALL_WEEK, maxNurses: 3, minNurses: 2, needsAnaesthesia: true, specialty: GYNAE, anySpecialty: true, autoFill: true, priority: 50, note: 'Gynae emergencies (any specialty may staff it)' },
  { id: 'SSN', name: 'SSN', section: 'main_ot', kind: 'list', active: true, autoFill: false, priority: 60 },
  { id: 'RR_MAIN', name: 'Main RR', section: 'recovery', kind: 'recovery', floor: null, active: true, activeDays: [0, 1, 2, 3, 4, 5, 6], minStaff: 4, pick: 'mix', autoFill: true, priority: 1 },
  { id: 'RR_2F', name: '2nd Floor RR', section: 'recovery', kind: 'recovery', floor: 2, active: true, activeDays: [0, 1, 2, 3, 4], minStaff: 0, pick: 'senior', autoFill: true, priority: 3 },
  { id: 'RR_3F', name: '3rd Floor RR', section: 'recovery', kind: 'recovery', floor: 3, active: true, activeDays: [0, 1, 2, 3, 4], minStaff: 2, pick: 'senior', autoFill: true, priority: 2 },
  // ENDO 1-4 = Minor OT 1-4 of the timetable; filled with MOT staff on days with a list
  ...[1, 2, 3, 4, 5].map((n) => ({ id: `ENDO${n}`, name: `ENDO ${n}`, section: 'mot', kind: 'endo', active: true, activeDays: [0, 1, 2, 3, 4], autoFill: true, priority: 70 + n })),
  { id: 'MOT_TL', name: 'MOT TL', section: 'mot', kind: 'single', active: true, autoFill: true, priority: 70 },
  { id: 'MOT_RR', name: 'MOT RR', section: 'mot', kind: 'recovery', active: true, minStaff: 0, autoFill: false, priority: 79 },
  // DOT is staffed by gynae OT nurses
  { id: 'DOT', name: 'DOT', section: 'dot', kind: 'or', active: true, activeDays: [0, 1, 2, 3, 4], maxNurses: 3, minNurses: 2, needsAnaesthesia: true, specialty: GYNAE, anySpecialty: false, autoFill: true, priority: 80, note: 'Gynae staff' },
  { id: 'DOT_RR', name: 'DOT RR', section: 'dot', kind: 'recovery', active: true, minStaff: 0, autoFill: false, priority: 81 },
  // MRI / Cath Lab / IR: open only on days with a list in the timetable; one anaesthesia
  // staff member (an administrator can give a list more places)
  ...[['MRI', 'MRI', 90], ['CATH', 'Cath Lab', 91], ['IR', 'IR', 92]].map(([id, name, priority]) => ({
    id, name, section: 'special', kind: 'single', active: true, listOnly: true, places: 1, staffCategory: 'anaesthesia', autoFill: true, priority,
  })),
];

// Weekly team plan (0 = Sunday) from the "New OR Timetable (Sept 2026)",
// approved by the OR committee. "Closed" / "No list" closes the room that day.
// Minor OT 1-4 of the timetable are the ENDO 1-4 rows of the sheet (MOT section).
const week = (...lists) => Object.fromEntries(lists.map((t, i) => [i, t]).filter(([, t]) => t));
export const DEFAULT_ROOM_SCHEDULE = {
  OR1: week('Emerg', 'Emerg', 'Emerg', 'Emerg', 'Emerg'),
  OR2: week('Urology', 'Closed', 'Urology', 'Urology', 'Urology'),
  OR3: week('Closed', 'Closed', 'Urology', 'Dental Pead', 'Closed'),
  OR4: week('Gyne', 'Peds surgery', 'Peds surgery', 'Peds surgery', 'Pain'),
  OR5: week('Opth', 'Peds Ophth', 'Opth', 'Opth', 'Opth (LA/GA)'),
  OR6: week('Ortho Hand', 'Ortho Trauma', 'Pain', 'Closed', 'Ortho Trauma'),
  OR7: week('Cardiac', 'Cardiac', 'Paed Pulmo (GA) / BMT', 'Cardiac', 'Thoracic'),
  OR8: week('No list', 'Vascular', 'IR', 'No list', 'No list'),
  OR9: week('ENT Otology', 'ENT Rhino', 'ENT Thyroid/H&N', 'ENT Otology', 'ENT Thyroid/H&N'),
  OR10: week('Ortho Oncology', 'Ortho Shoulder', 'Ortho Knee', 'Ortho Foot', 'Ortho Knee/Hip'),
  OR11: week('ENT General', 'Neurosurgery', 'Plastic', 'Closed', 'Neurosurgery'),
  OR12: week('OMFS', 'GS II', 'GS II', 'OMFS', 'Closed'),
  OR13: week('GS III', 'Closed', 'GS IV Colorectal', 'GS IV Bariatric', 'GS IV Bariatric'),
  ENDO1: week('Endo GI', 'Adult Pulmo (LA)', 'Closed', 'Urology (LA)', 'Adult Pulmo'),
  ENDO2: week('GS IV (GA)', 'ERCP (GA)', 'Endo GI', 'Endo GI', 'ERCP (GA)'),
  ENDO3: week('Endo GI', 'Endo GI', 'Endo GI', 'Endo GI', 'Endo GI'),
  ENDO4: week('Plastic Hand (LA)', 'Endo GS IV', 'Endo GI', 'Ped GI (GA)', 'Urology (LA)'),
  MRI: week(null, 'MRI (GA)', null, null, 'MRI (GA)'),
  CATH: week(null, null, null, 'Cath Lab (GA)', null),
};

// Days with C-arm (X-ray) priority: the cells marked yellow on the timetable.
export const DEFAULT_CARM_SCHEDULE = {
  OR2: [0, 2, 3, 4],
  OR4: [1, 2, 3, 4],
  OR6: [0, 1, 2, 4],
  OR10: [0, 2, 3, 4],
  OR11: [1, 4],
  ENDO2: [1, 4],
};

// Surgical team -> nursing specialty (roster section heading). A team name also
// matches longer names that start with it ("Ortho" covers "Ortho Knee/Hip").
// '*' = any specialty (an open room, staffed from whoever is available).
export const DEFAULT_TEAM_SPECIALTY = {
  'GS II': 'Gen/VAS', 'GS III': 'Gen/VAS', 'GS IV': 'Gen/VAS', Vascular: 'Gen/VAS',
  Ortho: 'ORTHO',
  ENT: 'ENT/ORAH Health', OMFS: 'ENT/ORAH Health', Dental: 'ENT/ORAH Health',
  NS: 'NEURO', Neurosurgery: 'NEURO', Urology: 'Urology',
  GYN: 'OBS/Gynae', Gyne: 'OBS/Gynae',
  Opth: 'Ophthalmology', Opthal: 'Ophthalmology', Ophthal: 'Ophthalmology', 'Peds Ophth': 'Ophthalmology',
  Cardiac: 'Cardio -Thoracic', Thoracic: 'Cardio -Thoracic',
  'Peds surgery': 'Paeds', 'Pead Sur': 'Paeds', 'Pead Surg': 'Paeds', 'Paed Pulmo': 'Paeds',
  Emerg: '*',
  // no matching nursing section in the roster yet: staffed as open rooms until confirmed
  Pain: '*', Plastic: '*',
  // the IR team uses the theatre as an extra room with its own staff: nobody from OT is allocated
  IR: '-',
};

/** Words of a team name: "OrthoTrauma" and "Ortho Trauma" both give ortho, trauma. */
export function teamWords(name) {
  return String(name || '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

/**
 * How well `key` names `team`: 0 = no match, otherwise the number of words it
 * covers. "GS IV" matches "GS IV Colorectal" and "GSIV", but not "GS III".
 */
export function teamMatch(key, team) {
  const k = teamWords(key).join('');
  const w = teamWords(team);
  if (!k) return 0;
  let acc = '';
  for (let i = 0; i < w.length; i++) {
    acc += w[i];
    if (acc === k) return i + 1 + (i === w.length - 1 ? 100 : 0); // a whole-name match beats a prefix
    if (acc.length >= k.length) break;
  }
  return 0;
}

// Label printed above a roster totals block -> staff category (tried in order).
export const DEFAULT_GROUP_RULES = [
  { pattern: 'scrub', category: 'ot_nurse' },
  { pattern: 'an(a)?esth|recovery|\\bRR\\b', category: 'anaesthesia' },
  { pattern: 'endoscop|\\bMOT\\b', category: 'mot' },
  { pattern: 'orderl', category: 'orderly' },
  { pattern: 'operating thea', category: 'ot_admin' },
];

export const DEFAULT_SETTINGS = {
  hospitalTimezone: 'Asia/Muscat',
  seniority: { thresholdId: 13000 }, // IDs up to 12999 are senior
  shiftSections: { D: 'morning', d: 'morning', E: 'evening', N: 'night', n: 'night' },
  // spare nurses may fill places in another specialty's room once every room has
  // its minimum from its own specialty
  allowCrossSpecialty: true,
  rotationDays: 14, // previous days looked at to move staff between rooms
  rooms: DEFAULT_ROOMS,
  roomSchedule: DEFAULT_ROOM_SCHEDULE,
  carmSchedule: DEFAULT_CARM_SCHEDULE,
  teamSpecialty: DEFAULT_TEAM_SPECIALTY,
  teamClosures: SUMMER_2026_CLOSURES, // [{ date: 'YYYY-MM-DD', team: 'GS IV' }]
  longDayCodes: ['d'],
  longNightCodes: ['n'], // 12-hour night (counted apart from the regular night N in the census)
  orientationMonths: 3, // new staff to OT: shown with * on the sheet for this long // 12-hour day: a senior on this code may also lead the evening shift
  weekendDays: [5, 6], // Friday, Saturday: weekend layout (no room distribution)
  fixed: {
    HN: { label: 'HN – Head Nurse', hints: ['Kauthar'], staffIds: [], mode: 'one' },
    DHN: { label: 'DHN – Deputy Head Nurse', hints: ['Naeema'], staffIds: [], mode: 'one' },
    REC_MAIN: { label: 'Main Reception', hints: ['Amal', 'Zuweina'], staffIds: [], mode: 'all' },
    REC_3F: { label: 'Third Floor Reception', hints: ['Ibtisam'], staffIds: [], mode: 'one', extra: 1 },
    REC_2F: { label: 'Second Floor Reception', hints: [], staffIds: [], mode: 'none' },
    CLERK: { label: 'Clerk', hints: ['Hisham'], staffIds: [], mode: 'one' },
    // placed in "Others" by default; can be moved by hand on any day
    OTHERS_ADMIN: { label: 'Others (administration)', area: 'OTHER', hints: ['Ahmed Al Hanawi'], staffIds: [], mode: 'all', optional: true },
    // sterile store nurse: chosen for each rota (roster period); staffIds is the default
    // if the SSN nurse is away, a spare senior OT nurse covers (working days; can be changed by hand)
    // always in the main recovery room (weekdays; the weekend has no room distribution)
    RR_MAIN_TEAM: { label: 'Main RR – always', area: 'RR_MAIN', hints: ['Khadija', 'Divya', 'Mohammed Al Hosni'], categories: ['anaesthesia'], staffIds: [], mode: 'all' },
    SSN: { label: 'SSN – Sterile Store Nurse', area: 'SSN', hints: ['Fahad'], categories: ['ot_nurse', 'ot_admin'], staffIds: [], mode: 'all', rota: [], fallback: 'senior', fallbackDays: [0, 1, 2, 3, 4] },
  },
  orderlyPosts: [],
  // medical orderlies on regular day duty (D) work in minor OT, except those named here,
  // who work in main OT; all other orderlies (d, E, N, n) work in main OT
  orderlyUnits: { motCodes: ['D'], mainHints: ['Hanan'], mainStaffIds: [] },
  groupRules: DEFAULT_GROUP_RULES,
  confirmed: {}, // key -> { by, at } for items of PENDING_CONFIRMATIONS
};

export { SUMMER_2026_CLOSURES };

export const PENDING_CONFIRMATIONS = [
  { key: 'seniority', text: 'Senior staff: IDs up to 12999 are senior (threshold 13000).' },
  { key: 'roomDistribution', text: 'Weekly plan loaded from the New OR Timetable (Sept 2026). Empty cells (OT 8 on Sun, Wed, Thu) are read as "no list" (closed); Minor OT 1–4 are the ENDO 1–4 rows.' },
  { key: 'carm', text: 'C-arm priority days read from the yellow marks (including small yellow dots): OT 2 Sun/Tue/Wed/Thu, OT 4 Mon–Thu, OT 6 Sun/Mon/Tue/Thu, OT 10 Sun/Tue/Wed/Thu, OT 11 Mon/Thu, Minor OT 2 Mon/Thu.' },
  { key: 'minNurses', text: 'At least 2 OT nurses of the room\'s own specialty per room; a third place may be filled from another specialty when there are spare nurses.' },
  { key: 'mainReception', text: 'Main Reception: Amal and Zuweina (both, when on duty) by default.' },
  { key: 'shiftSections', text: 'Evening and night staffing rules; 12-hour day (d) staff are allocated to morning rooms by default.' },
  { key: 'teamSpecialty', text: 'Team → nursing specialty. Pain, IR and Plastic have no nursing section in the roster and are staffed as open rooms (any specialty); Paed Pulmo/BMT → Paeds; Peds Ophth → Ophthalmology; Dental Pead → ENT/ORAH Health.' },
  { key: 'emergencyRoom', text: 'OR 1 (emergencies, any specialty) runs every day. Gynae nurses go to DOT first, then to the Emergency (gynae) room, which may also be staffed from other specialties.' },
  { key: 'radiology', text: 'MRI, Cath Lab and IR box: one anaesthesia staff member on days a patient needs anaesthesia (MRI Mon/Thu, Cath Lab Wed from the timetable; any other day the team leader opens it). IR in OT 8 (Tuesday) is the IR team\'s own extra room: no OT staff.' },
  { key: 'ssnCover', text: 'When the SSN nurse is away, a spare senior OT nurse covers SSN on working days (Sun–Thu).' },
  { key: 'weekend', text: 'Friday and Saturday use the weekend layout: no rooms or specialties, only who is on duty in each shift and who is team leader (most senior OT nurse). A day can be switched (e.g. a public holiday).' },
  { key: 'rrMain', text: 'Khadija, Divya and Mohmd.H (Mohammad Al-Hosni) are always in the Main RR on weekdays.' },
  { key: 'eveningLead', text: 'When the evening shift has no senior team leader, the most senior OT nurse on a 12-hour day (d) also leads the evening (keeps the morning place).' },
  { key: 'rotation', text: 'Rotation: staff are moved between rooms of their specialty based on the last 14 days, without taking them away from their specialty.' },
];

// Areas that are not rooms
export const SPECIAL_AREAS = {
  HN: { name: 'HN', kind: 'single' },
  DHN: { name: 'DHN', kind: 'single' },
  CLERK: { name: 'Clerk', kind: 'single' },
  REC_MAIN: { name: 'Main Reception', kind: 'list' },
  REC_2F: { name: '2nd Floor Reception', kind: 'list' },
  REC_3F: { name: '3rd Floor Reception', kind: 'list' },
  MORNING: { name: 'Morning Shift', kind: 'shift' },
  EVENING: { name: 'Evening Shift', kind: 'shift' },
  NIGHT: { name: 'Night Shift', kind: 'shift' },
  SICK: { name: 'Sick / Emergency Leave', kind: 'status' },
  COURSE: { name: 'Courses', kind: 'status' },
  COMP: { name: 'C/Q', kind: 'status' },
  NINE5: { name: '9–5', kind: 'status' },
  OTHER: { name: 'Others', kind: 'status' },
  ORDERLY: { name: 'Medical Orderlies', kind: 'orderly' },
};

/** Designated staff of a fixed post on a date: the rota entry covering the date, else the default. */
export function fixedStaffIds(f, date) {
  const r = (f.rota || []).find((x) => x.from <= date && date <= x.to && (x.staffIds || []).length);
  return r ? r.staffIds : f.staffIds || [];
}

export function specKey(s) {
  return String(s || '').toLowerCase().replace(/[^a-z]/g, '');
}
