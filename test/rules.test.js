// Rules added after the first review: fixed posts, gynae rooms, OR 1 emergencies,
// one person covering two places, closed-rooms schedule import.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDay } from '../shared/day.js';
import { generateAllocation, nurseCount, areaMembers, multiPlaced } from '../shared/engine.js';
import { validateDay } from '../shared/validate.js';
import { DEFAULT_SETTINGS } from '../shared/defaults.js';
import { sanitizeAllocation, nameMatchesHint, diffAllocation } from '../server/store.js';
import { parseClosureSchedule } from '../server/schedule.js';
import { buildXlsx } from '../server/xlsx.js';
import { buildDayXlsx } from '../server/exportSheet.js';
import { readXlsx } from '../server/xlsxRead.js';
import { buildDisplayNames } from '../shared/names.js';
import { settings, staff, room, SUNDAY } from './helpers.js';

const FRIDAY = '2026-12-18';
const run = (cfg, dir, codes, alloc = {}, date = SUNDAY) => {
  const duties = Object.fromEntries(Object.entries(codes).map(([id, code]) => [id, { code }]));
  const day = buildDay({ date, settings: cfg, directory: dir, duties, alloc });
  const { assignments } = generateAllocation(day, cfg, alloc);
  return { day, A: assignments, v: validateDay(day, { ...alloc, assignments }, cfg) };
};
const ids = (A, area, role) => areaMembers(A, area, role).map((m) => m.staffId).sort();

test('default rooms: OR 1 takes any specialty every day; DOT is gynae; Emergency is gynae but open to all', () => {
  const rooms = new Map(DEFAULT_SETTINGS.rooms.map((r) => [r.id, r]));
  assert.equal(rooms.get('OR1').anySpecialty, true);
  assert.deepEqual(rooms.get('OR1').activeDays, [0, 1, 2, 3, 4, 5, 6]);
  assert.equal(rooms.get('EMERGENCY').specialty, 'OBS/Gynae');
  assert.equal(rooms.get('EMERGENCY').anySpecialty, true);
  assert.equal(rooms.get('DOT').specialty, 'OBS/Gynae');
  assert.equal(rooms.get('DOT').anySpecialty, false);
});

test('gynae nurses go to DOT first, then the Emergency room, which other specialties may staff', () => {
  const cfg = settings();
  const dir = [
    staff(5001, 'ot_nurse', 'OBS/Gynae'), staff(5002, 'ot_nurse', 'OBS/Gynae'), staff(13001, 'ot_nurse', 'OBS/Gynae'),
    staff(5003, 'ot_nurse', 'ORTHO'), staff(13003, 'ot_nurse', 'ORTHO'), staff(13004, 'ot_nurse', 'ORTHO'),
  ];
  const codes = Object.fromEntries(dir.map((s) => [s.staffId, 'D']));
  const sun = run(cfg, dir, codes);
  assert.deepEqual(ids(sun.A, 'DOT', 'tl'), ['5001'], 'the most senior gynae nurse leads DOT');
  assert.equal(ids(sun.A, 'DOT').filter((id) => ['5001', '5002', '13001'].includes(id)).length, 2, 'DOT gets its 2 gynae nurses first');
  const third = ['5002', '13001'].find((id) => !ids(sun.A, 'DOT').includes(id));
  assert.ok(ids(sun.A, 'EMERGENCY').includes(third), 'the next gynae nurse goes to the Emergency room');
  assert.ok(nurseCount(sun.A, 'EMERGENCY') >= 2, 'other specialties complete the Emergency room');
  // a Friday switched to the weekday layout (rooms): no DOT list, so gynae nurses staff the Emergency room
  const fri = run(cfg, dir, codes, { layout: 'weekday' }, FRIDAY);
  assert.equal(nurseCount(fri.A, 'DOT'), 0);
  assert.deepEqual(ids(fri.A, 'EMERGENCY', 'tl'), ['5001']);
});

test('clerk and the named administrator in "Others" are placed by default, and can be moved by hand', () => {
  const cfg = settings();
  cfg.fixed.CLERK.staffIds = ['14999'];
  cfg.fixed.OTHERS_ADMIN.staffIds = ['4999'];
  const dir = [staff(14999, 'unknown'), staff(4999, 'ot_admin')];
  let r = run(cfg, dir, { 14999: 'D', 4999: 'D' });
  assert.equal(r.A['14999'].area, 'CLERK');
  assert.equal(r.A['4999'].area, 'OTHER');
  r = run(cfg, dir, { 14999: 'D', 4999: 'D' }, { assignments: { 4999: { area: 'HN', role: 'staff', manual: true, order: 1 } } });
  assert.equal(r.A['4999'].area, 'HN', 'a hand placement wins over the default');
  r = run(cfg, dir, { 14999: 'D', 4999: 'L' });
  assert.equal(r.A['4999'], undefined);
  assert.ok(!r.v.issues.some((i) => i.key.includes('OTHERS_ADMIN') && i.severity !== 'warning'), 'no shortage when he is away');
});

test('fixed-post name hints: first name, or several words of the full name', () => {
  assert.equal(nameMatchesHint('HISHAM SUHAIL MUSLEM', 'Hisham'), true);
  assert.equal(nameMatchesHint('AHMED AL HANAWI', 'Ahmed Al Hanawi'), true);
  assert.equal(nameMatchesHint('AHMED AL BUSAIDI', 'Ahmed Al Hanawi'), false);
  assert.equal(nameMatchesHint('Said Hisham', 'Hisham'), false);
});

test('one person in two rooms: allowed by hand, counted in both, highlighted by a warning', () => {
  const cfg = settings();
  for (const r of cfg.rooms) if (r.kind === 'or') r.active = false;
  for (const id of ['OR2', 'OR3']) Object.assign(room(cfg, id), { active: true, specialty: 'ORTHO', anySpecialty: false });
  const dir = [staff(5001, 'ot_nurse', 'ORTHO'), staff(5002, 'ot_nurse', 'ORTHO'), staff(13001, 'ot_nurse', 'ORTHO')];
  const alloc = { assignments: { 5001: { area: 'OR2', role: 'tl', manual: true, order: 1, also: [{ area: 'OR3', role: 'tl', order: 2 }] } } };
  const { A, v } = run(cfg, dir, { 5001: 'D', 5002: 'D', 13001: 'D' }, alloc);
  assert.deepEqual(A['5001'].also, [{ area: 'OR3', role: 'tl', order: 2 }], 'kept on regeneration');
  assert.deepEqual(ids(A, 'OR3', 'tl'), ['5001'], 'the second place fills the TL slot of OR 3');
  assert.ok(!ids(A, 'OR3', 'tl').includes('5002'));
  assert.deepEqual([...multiPlaced(A).entries()], [['5001', ['OR2', 'OR3']]]);
  const dual = v.issues.find((i) => i.key === 'dual:5001');
  assert.equal(dual.severity, 'warning', 'a warning, not a conflict');
  assert.equal(v.issues.filter((i) => i.severity === 'critical').length, 0);
  // the engine never invents a second place
  const plain = run(cfg, dir, { 5001: 'D', 5002: 'D', 13001: 'D' });
  assert.equal(multiPlaced(plain.A).size, 0);
});

test('second places survive saving, are cleaned, and show in the Excel file', () => {
  const clean = sanitizeAllocation({ assignments: { 1: { area: 'OR2', role: 'tl', manual: false, order: 1, also: [{ area: 'OR2', role: 'nurse' }, { area: 'OR3', role: 'nurse', order: 4 }, { bad: 1 }] } } });
  assert.deepEqual(clean.assignments['1'], { area: 'OR2', role: 'tl', manual: true, order: 1, also: [{ area: 'OR3', role: 'nurse', order: 4 }] });
  const d = diffAllocation({ assignments: { 1: { area: 'OR2', role: 'tl' } } }, clean);
  assert.deepEqual(d.moves, [{ staffId: '1', secondFrom: null, secondTo: 'OR3/nurse' }]);

  const cfg = settings();
  const dir = [staff(5001, 'ot_nurse', 'ORTHO', 'Mona Test')];
  const day = buildDay({ date: SUNDAY, settings: cfg, directory: dir, duties: { 5001: { code: 'D' } }, alloc: {} });
  const xlsx = buildDayXlsx({ day, alloc: { assignments: { 5001: { area: 'OR2', role: 'tl', manual: true, also: [{ area: 'OR3', role: 'tl' }] } } }, status: 'draft' });
  const cells = readXlsx(xlsx)[0].rows.flat();
  assert.equal(cells.filter((c) => c === 'Mona ×2').length, 2);
  assert.ok(cells.some((c) => c.startsWith('×2 = covers two places')));
});

test('closures close the team room, or the area named in the schedule (e.g. MRI)', () => {
  const cfg = settings({ roomSchedule: { OR2: { 0: 'GS IV' } }, teamClosures: [{ date: SUNDAY, team: 'GSIV' }, { date: SUNDAY, team: 'MRI' }] });
  const day = buildDay({ date: SUNDAY, settings: cfg, directory: [], duties: {}, alloc: {} });
  const r = (id) => day.rooms.find((x) => x.id === id);
  assert.equal(r('OR2').active, false);
  assert.equal(r('MRI').active, false);
  assert.equal(r('OR3').active, true);
  // the room can be changed to another specialty, or to any specialty, for one day
  const day2 = buildDay({ date: SUNDAY, settings: cfg, directory: [], duties: {}, alloc: { roomOverrides: { OR3: { specialty: 'Urology' }, OR4: { anySpecialty: true } } } });
  assert.equal(day2.rooms.find((x) => x.id === 'OR3').specialty, 'Urology');
  assert.equal(day2.rooms.find((x) => x.id === 'OR4').anySpecialty, true);
});

test('closed-rooms schedule workbook: dates, teams and year from the weekdays', () => {
  const t = (v) => ({ v, style: {} });
  const rows = [
    [t(''), t('June 14th - July 2nd OT Summer Closed Rooms Schedule')],
    [t('Month/ W'), t('June (14th-18th)')],
    [t('Day/ \nDate'), t('Sun \n14 Jun '), t('Mon\n 15 Jun'), t('Tue\n 16 Jun')],
    [t('Room Closed /Team'), t('GS IV '), t('GS II '), t('')],
    [t('Room Closed /Team'), t('urology'), t('MRI'), t('Opthal')],
  ];
  const buf = buildXlsx({ name: 'Schedule', rows, merges: [], widths: [10, 10, 10, 10] });
  const r = parseClosureSchedule(buf, { today: new Date('2026-12-11T00:00:00Z') });
  assert.equal(r.ok, true);
  assert.equal(r.year, 2026);
  assert.deepEqual(r.closures, [
    { date: '2026-06-14', team: 'GS IV' }, { date: '2026-06-14', team: 'urology' },
    { date: '2026-06-15', team: 'GS II' }, { date: '2026-06-15', team: 'MRI' },
    { date: '2026-06-16', team: 'Opthal' },
  ]);
  const bad = parseClosureSchedule(buildXlsx({ name: 'x', rows: [[t('Day'), t('Tue 14 Jun')]], merges: [], widths: [10, 10] }), { today: new Date('2026-12-11T00:00:00Z') });
  assert.equal(bad.ok, false, 'weekday that fits no nearby year is rejected');
});

test('the bundled summer schedule matches the hospital file (55 days, 107 closures)', () => {
  const c = DEFAULT_SETTINGS.teamClosures;
  assert.equal(c.length, 107);
  assert.equal(new Set(c.map((x) => x.date)).size, 55);
  assert.equal(c[0].date, '2026-06-14');
  assert.equal(c[c.length - 1].date, '2026-08-27');
});

test('Sept 2026 timetable: teams, closed rooms, open rooms and C-arm days', () => {
  const s = structuredClone(DEFAULT_SETTINGS);
  const on = (date) => new Map(buildDay({ date, settings: s, directory: [], duties: {}, alloc: {} }).rooms.map((r) => [r.id, r]));
  const sun = on('2026-12-13');
  const mon = on('2026-12-14');
  const tue = on('2026-12-15');
  assert.equal(sun.get('OR2').specialty, 'Urology');
  assert.equal(sun.get('OR2').carm, true);
  assert.equal(mon.get('OR2').active, false, 'Closed in the timetable');
  assert.equal(sun.get('OR8').active, false, 'no list');
  assert.equal(sun.get('OR4').specialty, 'OBS/Gynae');
  assert.equal(tue.get('OR6').anySpecialty, true, 'Pain list: open room');
  assert.equal(tue.get('OR13').specialty, 'Gen/VAS', 'GS IV Colorectal');
  assert.equal(sun.get('OR10').specialty, 'ORTHO');
  assert.equal(mon.get('OR10').carm, false);
  assert.equal(sun.get('OR1').anySpecialty, true);
  assert.equal(mon.get('OR11').specialty, 'NEURO');
  assert.equal(tue.get('OR7').specialty, 'Paeds');
  assert.equal(mon.get('ENDO2').team, 'ERCP (GA)');
  assert.equal(mon.get('ENDO2').carm, true);
  assert.equal(tue.get('ENDO1').active, false);
  for (const r of sun.values()) assert.equal(r.teamUnmapped, false, `${r.id} team is mapped`);
});

test('each room gets 2 of its own specialty before spare nurses of other specialties fill the third place', () => {
  const cfg = settings();
  for (const r of cfg.rooms) if (r.kind === 'or') r.active = false;
  Object.assign(room(cfg, 'OR2'), { active: true, specialty: 'ORTHO', anySpecialty: false });
  Object.assign(room(cfg, 'OR3'), { active: true, specialty: 'Urology', anySpecialty: false });
  const dir = [staff(5001, 'ot_nurse', 'ORTHO'), staff(13001, 'ot_nurse', 'ORTHO'), staff(5002, 'ot_nurse', 'Urology'), staff(13002, 'ot_nurse', 'Urology'), staff(13003, 'ot_nurse', 'Urology'), staff(13004, 'ot_nurse', 'Urology')];
  const { A, v } = run(cfg, dir, Object.fromEntries(dir.map((s) => [s.staffId, 'D'])));
  assert.deepEqual(ids(A, 'OR2'), ['13001', '13004', '5001'].sort(), 'the spare Urology nurse completes the Ortho room');
  assert.equal(nurseCount(A, 'OR3'), 3);
  assert.ok(!v.issues.some((i) => i.key.startsWith('same:') || i.key.startsWith('spec:')), 'mixing a spare place is not an issue');
  // with only one Ortho nurse, the room is reported
  const short = run(cfg, dir.filter((s) => s.staffId !== '13001'), Object.fromEntries(dir.map((s) => [s.staffId, 'D'])));
  assert.ok(short.v.issues.some((i) => i.key === 'same:OR2' && i.severity === 'shortage'));
});

test('rotation: staff move to another room of their specialty instead of repeating yesterday', () => {
  const cfg = settings();
  for (const r of cfg.rooms) if (r.kind === 'or') r.active = false;
  for (const id of ['OR2', 'OR3']) Object.assign(room(cfg, id), { active: true, specialty: 'ORTHO', anySpecialty: false });
  const dir = [staff(5001, 'ot_nurse', 'ORTHO'), staff(5002, 'ot_nurse', 'ORTHO'), staff(13001, 'ot_nurse', 'ORTHO'), staff(13002, 'ot_nurse', 'ORTHO')];
  const codes = Object.fromEntries(dir.map((s) => [s.staffId, 'D']));
  const first = run(cfg, dir, codes);
  // yesterday's places become history
  const history = {};
  for (const [id, a] of Object.entries(first.A)) history[id] = [{ date: '2026-12-12', area: a.area }];
  const day = buildDay({ date: SUNDAY, settings: cfg, directory: dir, duties: Object.fromEntries(Object.entries(codes).map(([k, c]) => [k, { code: c }])), alloc: {} });
  const next = generateAllocation(day, cfg, {}, { history }).assignments;
  for (const id of Object.keys(first.A)) assert.notEqual(next[id].area, first.A[id].area, `${id} changes room`);
  assert.equal(ids(next, 'OR2', 'tl').length, 1);
  assert.ok(['5001', '5002'].includes(ids(next, 'OR2', 'tl')[0]), 'team leaders stay senior');
  // without history the result is the same as before (deterministic)
  assert.deepEqual(generateAllocation(day, cfg, {}).assignments, first.A);
});

test('MOT staff fill the minor OT (ENDO) rooms that have a list', () => {
  const s = structuredClone(DEFAULT_SETTINGS);
  for (const f of Object.values(s.fixed)) f.staffIds = [];
  const dir = [5001, 13001, 13002, 13003, 13004, 13005, 13006, 13007].map((id) => staff(id, 'mot'));
  const { A } = run(s, dir, Object.fromEntries(dir.map((x) => [x.staffId, 'D'])), {}, '2026-12-15'); // Tuesday: ENDO 1 closed
  assert.deepEqual(ids(A, 'MOT_TL'), ['5001']);
  assert.equal(ids(A, 'ENDO1').length, 0);
  for (const e of ['ENDO2', 'ENDO3', 'ENDO4']) assert.equal(ids(A, e).length, 2, e);
  assert.equal(ids(A, 'ENDO5').length, 0, 'no list for ENDO 5');
});

test('long first names are shortened recognisably, never into someone else\'s name', () => {
  const m = buildDisplayNames([
    { staffId: '1', fullName: 'Abdul Rahman Khalid Test' }, { staffId: '2', fullName: 'Josnamol Test' },
    { staffId: '3', fullName: 'Ajithkumar Test' }, { staffId: '4', fullName: 'ABDUL GAFOOR T A' },
    { staffId: '5', fullName: 'Sincymol Test' }, { staffId: '6', fullName: 'Sincy Other' },
    { staffId: '7', fullName: 'Abdullah Test' }, { staffId: '8', fullName: 'Mona Test', displayName: 'Mona K' },
  ]);
  assert.equal(m.get('1'), 'A.Rahman');
  assert.equal(m.get('2'), 'Josna');
  assert.equal(m.get('3'), 'Ajith');
  assert.equal(m.get('4'), 'A.Gafoor');
  assert.equal(m.get('5'), 'Sincymol', 'kept in full: "Sincy" is someone else');
  assert.equal(m.get('6'), 'Sincy');
  assert.equal(m.get('7'), 'Abdullah');
  assert.equal(m.get('8'), 'Mona K', 'a name set in the Staff Directory wins');
});

test('MRI / Cath Lab / IR: one anaesthesia staff member on list days only; more places by setting', () => {
  const s = structuredClone(DEFAULT_SETTINGS);
  for (const f of Object.values(s.fixed)) f.staffIds = [];
  const dir = [7001, 7002, 7003, 7004, 7005, 7006, 7007, 7008, 15001, 15002, 15003, 15004, 15005, 15006, 15007, 15008, 15009, 15010, 15011, 15012, 15013, 15014, 15015, 15016, 15017, 15018].map((id) => staff(id, 'anaesthesia'));
  const codes = Object.fromEntries(dir.map((x) => [x.staffId, 'D']));
  const mon = run(s, dir, codes, {}, '2026-12-14');
  assert.equal(ids(mon.A, 'MRI').length, 1, 'MRI (GA) on Monday');
  assert.equal(ids(mon.A, 'CATH').length, 0);
  assert.equal(mon.day.rooms.find((r) => r.id === 'CATH').active, false, 'no Cath Lab list on Monday');
  const wed = run(s, dir, codes, {}, '2026-12-16');
  assert.equal(ids(wed.A, 'CATH').length, 1);
  assert.equal(ids(wed.A, 'MRI').length, 0);
  const two = run(s, dir, codes, { roomOverrides: { MRI: { places: 2 } } }, '2026-12-14');
  assert.equal(ids(two.A, 'MRI').length, 2);
  // two people without the extra place is a conflict
  const day = buildDay({ date: '2026-12-14', settings: s, directory: dir, duties: Object.fromEntries(Object.entries(codes).map(([k, c]) => [k, { code: c }])), alloc: {} });
  const v = validateDay(day, { assignments: { 7001: { area: 'MRI', role: 'staff' }, 7002: { area: 'MRI', role: 'staff' } } }, s);
  assert.ok(v.issues.some((i) => i.key === 'single:MRI' && i.severity === 'critical'));
});

test('SSN: default sterile store nurse, or the one chosen for the rota', () => {
  const cfg = settings();
  cfg.fixed.SSN.staffIds = ['4001'];
  cfg.fixed.SSN.rota = [{ from: '2026-12-20', to: '2027-01-16', staffIds: ['4002'] }];
  const dir = [staff(4001, 'ot_nurse', 'ENT/ORAH Health'), staff(4002, 'ot_nurse', 'ORTHO')];
  const codes = { 4001: 'D', 4002: 'D' };
  assert.deepEqual(ids(run(cfg, dir, codes).A, 'SSN'), ['4001']);
  assert.deepEqual(ids(run(cfg, dir, codes, {}, '2026-12-20').A, 'SSN'), ['4002']);
  const off = run(cfg, dir, { 4001: 'L', 4002: 'D' });
  assert.ok(off.v.issues.some((i) => i.key === 'fixed:SSN' && i.severity === 'shortage'), 'an empty SSN is reported');
});

test('SSN cover: a spare senior OT nurse when the SSN nurse is away (working days), not taken from a room minimum', () => {
  const cfg = settings();
  cfg.fixed.SSN.fallback = 'senior';
  cfg.fixed.SSN.fallbackDays = [0, 1, 2, 3, 4];
  cfg.fixed.SSN.staffIds = ['4001'];
  for (const r of cfg.rooms) if (r.kind === 'or') r.active = false;
  Object.assign(room(cfg, 'OR2'), { active: true, specialty: 'ORTHO', anySpecialty: false });
  const dir = [staff(4001, 'ot_nurse', 'ENT/ORAH Health'), staff(5001, 'ot_nurse', 'ORTHO'), staff(13001, 'ot_nurse', 'ORTHO'), staff(5002, 'ot_nurse', 'Urology'), staff(13002, 'ot_nurse', 'Urology')];
  const r = run(cfg, dir, { 4001: 'L', 5001: 'D', 13001: 'D', 5002: 'D', 13002: 'D' });
  assert.deepEqual(ids(r.A, 'SSN'), ['5002'], 'the spare senior (Urology has no room) covers SSN');
  assert.deepEqual(ids(r.A, 'OR2', 'tl'), ['5001'], 'the Ortho senior stays in the Ortho room');
  assert.ok(r.v.issues.some((i) => i.key === 'fixedsub:SSN' && i.severity === 'warning'), 'shown as a replacement');
  const fri = run(cfg, dir, { 4001: 'L', 5001: 'D', 13001: 'D', 5002: 'D', 13002: 'D' }, {}, FRIDAY);
  assert.equal(ids(fri.A, 'SSN').length, 0, 'no cover on Friday');
});

test('IR team in OT 8 needs no OT staff; the MRI/IR/Cath box opens on demand with one anaesthesia nurse', () => {
  const s = structuredClone(DEFAULT_SETTINGS);
  for (const f of Object.values(s.fixed)) f.staffIds = [];
  delete s.fixed.SSN.fallback;
  const dir = [5001, 5002, 13001, 13002, 13003, 13004].map((id) => staff(id, 'ot_nurse', 'ENT/ORAH Health')).concat(Array.from({ length: 30 }, (_, i) => staff(7001 + i, 'anaesthesia')));
  const codes = Object.fromEntries(dir.map((x) => [x.staffId, 'D']));
  const tue = run(s, dir, codes, {}, '2026-12-15');
  const or8 = tue.day.rooms.find((r) => r.id === 'OR8');
  assert.equal(or8.active, true);
  assert.equal(or8.noStaff, true);
  assert.equal(ids(tue.A, 'OR8').length, 0, 'nobody from OT in the IR team\'s room');
  assert.ok(!tue.v.issues.some((i) => i.area === 'OR8' || (i.areas || []).includes('OR8')), 'and nothing reported for it');
  assert.equal(tue.day.rooms.find((r) => r.id === 'IR').active, false, 'the IR box has no list');
  const opened = run(s, dir, codes, { roomOverrides: { IR: { active: true } } }, '2026-12-15');
  assert.equal(ids(opened.A, 'IR').length, 1, 'opened for a patient needing anaesthesia');
  assert.equal(opened.day.people.find((p) => p.staffId === ids(opened.A, 'IR')[0]).category, 'anaesthesia');
});

test('rooms are for nurses: a medical orderly outside the orderlies box is a conflict', () => {
  const cfg = settings();
  const dir = [staff(9001, 'orderly')];
  const day = buildDay({ date: SUNDAY, settings: cfg, directory: dir, duties: { 9001: { code: 'D' } }, alloc: {} });
  const { assignments } = generateAllocation(day, cfg, {});
  assert.equal(assignments['9001'].area, 'ORDERLY');
  const v = validateDay(day, { assignments: { 9001: { area: 'OR1', role: 'nurse' } } }, cfg);
  assert.ok(v.issues.some((i) => i.key === 'orderly:9001' && i.severity === 'critical'));
});

test('a TL can mark a theatre for the day as used by an outside team (no OT staff); the sheet says so', () => {
  const cfg = settings();
  const dir = [staff(5001, 'ot_nurse', 'ORTHO'), staff(13001, 'ot_nurse', 'ORTHO'), staff(7001, 'anaesthesia')];
  const alloc = { roomOverrides: { OR2: { noStaff: true, team: 'IR' } } };
  const r = run(cfg, dir, { 5001: 'D', 13001: 'D', 7001: 'D' }, alloc);
  const or2 = r.day.rooms.find((x) => x.id === 'OR2');
  assert.equal(or2.noStaff, true);
  assert.equal(ids(r.A, 'OR2').length, 0);
  const cells = readXlsx(buildDayXlsx({ day: r.day, alloc: { ...alloc, assignments: r.A }, status: 'draft' }))[0].rows.flat();
  assert.ok(cells.includes('IR · own staff'));
  assert.ok(cells.includes('no OT staff needed'));
});

const SATURDAY = '2026-12-19';

test('weekend: no rooms or specialties, only who is on duty in each shift and who leads it', () => {
  const cfg = settings();
  const dir = [
    staff(5001, 'ot_nurse', 'OBS/Gynae'), staff(4001, 'ot_nurse', 'ORTHO'), staff(13001, 'ot_nurse', 'Urology'),
    staff(7001, 'anaesthesia'), staff(7002, 'anaesthesia'), staff(9001, 'orderly'), staff(8001, 'mot'),
    staff(5101, 'ot_nurse', 'ORTHO'), staff(13101, 'ot_nurse', 'ORTHO'),
  ];
  const codes = { 5001: 'D', 4001: 'D', 13001: 'd', 7001: 'D', 7002: 'D', 9001: 'D', 8001: 'D', 5101: 'E', 13101: 'N' };
  for (const date of [FRIDAY, SATURDAY]) {
    const r = run(cfg, dir, codes, {}, date);
    assert.equal(r.day.weekend, true);
    assert.ok(r.day.rooms.every((x) => !x.active), 'no room distribution');
    assert.deepEqual(ids(r.A, 'MORNING').sort(), ['13001', '4001', '5001', '7001', '7002', '8001'].sort(), 'everyone on morning duty is listed');
    assert.deepEqual(ids(r.A, 'MORNING', 'tl'), ['4001'], 'the most senior OT nurse leads, whatever the specialty');
    assert.equal(r.A['9001'].area, 'ORDERLY');
    assert.deepEqual(ids(r.A, 'EVENING', 'tl'), ['5101']);
    assert.deepEqual(ids(r.A, 'NIGHT', 'tl'), ['13101']);
    assert.ok(!r.v.issues.some((i) => i.severity !== 'warning'), `no shortages on a weekend: ${r.v.issues.map((i) => i.key)}`);
  }
  // a weekday can be switched to the weekend layout (public holiday), and back
  const hol = run(cfg, dir, codes, { layout: 'weekend' }, SUNDAY);
  assert.equal(hol.day.weekend, true);
  assert.equal(ids(hol.A, 'MORNING', 'tl')[0], '4001');
  const sun = run(cfg, dir, codes, {}, SUNDAY);
  assert.equal(sun.day.weekend, false);
  assert.equal(ids(sun.A, 'MORNING').length, 0);
  // a room place on a weekend is a conflict: the rooms are not used
  const v = validateDay(run(cfg, dir, codes, {}, FRIDAY).day, { assignments: { 4001: { area: 'OR2', role: 'tl' } } }, cfg);
  assert.ok(v.issues.some((i) => i.key === 'closed:4001' && i.severity === 'critical'));
  // Excel lists the shifts without rooms
  const fri = run(cfg, dir, codes, {}, FRIDAY);
  const cells = readXlsx(buildDayXlsx({ day: fri.day, alloc: { assignments: fri.A }, status: 'draft' }))[0].rows.flat();
  assert.ok(cells.includes('MORNING SHIFT') && cells.includes('MOT') && cells.includes('ANA / RR'), 'main OT, MOT and anaesthesia listed as separate units');
  assert.ok(!cells.includes('MAIN OT'));
});

test('Khadija, Divya and Mohmd.H are always in the Main RR on weekdays', () => {
  const s = structuredClone(DEFAULT_SETTINGS);
  const f = s.fixed.RR_MAIN_TEAM;
  assert.equal(f.area, 'RR_MAIN');
  assert.deepEqual(f.hints, ['Khadija', 'Divya', 'Mohammed Al Hosni']);
  assert.ok(nameMatchesHint('MOHAMMAD AL-HOSNI', 'Mohammed Al Hosni'), 'Mohammad / Mohammed are the same name');
  assert.ok(!nameMatchesHint('Mohammed Juma Al Ghanboosi', 'Mohammed Al Hosni'));
  const cfg = settings();
  cfg.fixed.RR_MAIN_TEAM.staffIds = ['7001', '7002', '7003'];
  const dir = Array.from({ length: 12 }, (_, i) => staff(7001 + i, 'anaesthesia')).concat([staff(5001, 'ot_nurse', 'ORTHO')]);
  const codes = Object.fromEntries(dir.map((x) => [x.staffId, 'D']));
  for (let k = 0; k < 3; k++) {
    const r = run(cfg, dir, codes);
    for (const id of ['7001', '7002', '7003']) assert.equal(r.A[id].area, 'RR_MAIN');
  }
  const fri = run(cfg, dir, codes, {}, FRIDAY);
  assert.equal(fri.A['7001'].area, 'MORNING', 'weekend: no rooms');
});

test('short names: Mohammed -> Mohmd; several Mohammeds get the family initial (Mohmd.H, Mohmd.G)', () => {
  const one = buildDisplayNames([{ staffId: '1', fullName: 'MOHAMMAD AL-HOSNI' }]);
  assert.equal(one.get('1'), 'Mohmd');
  const two = buildDisplayNames([{ staffId: '1', fullName: 'MOHAMMAD AL-HOSNI' }, { staffId: '2', fullName: 'Mohammed Juma Al Ghanboosi' }]);
  assert.equal(two.get('1'), 'Mohmd.H');
  assert.equal(two.get('2'), 'Mohmd.G');
  const three = buildDisplayNames([{ staffId: '1', fullName: 'MOHAMMAD AL-HOSNI' }, { staffId: '2', fullName: 'Mohammed Al Harthy' }, { staffId: '3', fullName: 'Muhammad Al Ghanboosi' }]);
  assert.deepEqual([three.get('1'), three.get('2'), three.get('3')], ['Mohmd.Ho', 'Mohmd.Ha', 'Mohmd.G']);
  assert.equal(buildDisplayNames([{ staffId: '3', fullName: 'Shinimole Test' }]).get('3'), 'Shini');
  assert.equal(buildDisplayNames([{ staffId: '4', fullName: 'Mohammed X', displayName: 'Hamoud' }]).get('4'), 'Hamoud', 'a name set in the directory wins');
});

test('evening without a senior team leader: the most senior OT nurse on a 12-hour day (d) also leads it', () => {
  const cfg = settings();
  const dir = [staff(4001, 'ot_nurse', 'ORTHO'), staff(4002, 'ot_nurse', 'ORTHO'), staff(13001, 'ot_nurse', 'ORTHO'), staff(13002, 'ot_nurse', 'Urology'), staff(13003, 'ot_nurse', 'Urology')];
  const codes = { 4001: 'D', 4002: 'd', 13001: 'D', 13002: 'E', 13003: 'E' };
  const r = run(cfg, dir, codes);
  assert.deepEqual(ids(r.A, 'EVENING', 'tl'), ['4002'], 'the senior on d leads the evening');
  assert.notEqual(r.A['4002'].area, 'EVENING', 'and keeps the morning place');
  assert.ok(r.A['4002'].also.some((x) => x.area === 'EVENING' && x.shift));
  assert.deepEqual(ids(r.A, 'EVENING', 'staff'), ['13002', '13003'], 'the junior evening staff stay in the evening list');
  assert.equal(multiPlaced(r.A).has('4002'), false, 'not shown as a duplicate');
  assert.ok(!r.v.issues.some((i) => i.key.startsWith('dual:') || i.key.startsWith('shiftm:') || i.key === 'eveningsenior'), r.v.issues.map((i) => i.key).join());
  // kept as an automatic place when saved
  const saved = sanitizeAllocation({ assignments: r.A });
  assert.equal(saved.assignments['4002'].manual, false);
  assert.ok(saved.assignments['4002'].also[0].shift);
  // a senior on evening duty leads it herself
  const r2 = run(cfg, dir, { ...codes, 4001: 'E' });
  assert.deepEqual(ids(r2.A, 'EVENING', 'tl'), ['4001']);
  assert.equal(r2.A['4002'].also, undefined);
  // no senior on d: the junior leads and a warning says so
  const r3 = run(cfg, dir, { ...codes, 4002: 'D' });
  assert.deepEqual(ids(r3.A, 'EVENING', 'tl'), ['13002']);
  assert.ok(r3.v.issues.some((i) => i.key === 'eveningsenior'));
  // weekends too
  const fri = run(cfg, dir, codes, {}, FRIDAY);
  assert.equal(fri.A['4002'].area, 'MORNING');
  assert.deepEqual(ids(fri.A, 'EVENING', 'tl'), ['4002']);
});

test('main OT, anaesthesia and minor OT are separate units: no cross-cover between anaesthesia and MOT', () => {
  const cfg = settings();
  for (const r of cfg.rooms) if (r.kind === 'or' || r.kind === 'recovery') r.active = false;
  Object.assign(room(cfg, 'OR2'), { active: true, specialty: 'ORTHO', anySpecialty: false });
  const alloc = { roomOverrides: { ENDO2: { team: 'Endo GI' } } };
  const dir = [staff(5001, 'ot_nurse', 'ORTHO'), staff(13001, 'ot_nurse', 'ORTHO'), staff(8001, 'mot'), staff(8002, 'mot'), staff(8003, 'mot'), staff(8004, 'mot')];
  const r = run(cfg, dir, Object.fromEntries(dir.map((x) => [x.staffId, 'D'])), alloc);
  assert.equal(ids(r.A, 'OR2', 'an').length, 0, 'no anaesthesia staff on duty: MOT staff are not used as A.N');
  assert.ok(r.v.issues.some((i) => i.key === 'an:OR2' && i.severity === 'shortage'));
  const dir2 = [staff(5001, 'ot_nurse', 'ORTHO'), staff(13001, 'ot_nurse', 'ORTHO'), staff(8001, 'mot'), staff(7001, 'anaesthesia'), staff(7002, 'anaesthesia'), staff(7003, 'anaesthesia')];
  const r2 = run(cfg, dir2, Object.fromEntries(dir2.map((x) => [x.staffId, 'D'])), alloc);
  assert.ok(ids(r2.A, 'ENDO2').every((id) => r2.day.people.find((p) => p.staffId === id).category === 'mot'), 'ENDO rooms take MOT staff only');
  assert.equal(ids(r2.A, 'MOT_TL').concat(ids(r2.A, 'ENDO2')).length, 1);
});

test('staffing census: posts and shifts, 12-hour apart from regular hours, orderlies and orientees', async () => {
  const { census } = await import('../shared/census.js');
  const { inOrientation } = await import('../shared/day.js');
  assert.equal(inOrientation('2026-10-01', '2026-12-31'), true);
  assert.equal(inOrientation('2026-10-01', '2027-01-01'), false, 'three months');
  assert.equal(inOrientation('2026-10-01', '2026-09-30'), false);
  const cfg = settings();
  cfg.fixed.HN.staffIds = ['3001'];
  cfg.fixed.DHN.staffIds = ['3002'];
  cfg.fixed.REC_MAIN.staffIds = ['3003', '3004'];
  cfg.fixed.REC_3F.staffIds = ['3005'];
  cfg.fixed.CLERK.staffIds = ['15001'];
  const dir = [
    staff(3001, 'ot_admin'), staff(3002, 'ot_admin'), staff(3003, 'ot_nurse', 'ORTHO'), staff(3004, 'ot_nurse', 'ORTHO'), staff(3005, 'ot_nurse', 'ORTHO'),
    staff(15001, 'unknown'),
    staff(5001, 'ot_nurse', 'ORTHO'), staff(13001, 'ot_nurse', 'ORTHO'), staff(13002, 'ot_nurse', 'ORTHO'), staff(13003, 'ot_nurse', 'ORTHO'),
    staff(7001, 'anaesthesia'), staff(7002, 'anaesthesia'), staff(8001, 'mot'),
    staff(4101, 'ot_nurse', 'ORTHO'), staff(13101, 'ot_nurse', 'ORTHO'), staff(13102, 'anaesthesia'),
    staff(4201, 'ot_nurse', 'ORTHO'), staff(13201, 'ot_nurse', 'ORTHO'), staff(13202, 'ot_nurse', 'ORTHO'),
    staff(9001, 'orderly'), staff(9002, 'orderly'),
    staff(8002, 'mot'), staff(8003, 'mot'), staff(13301, 'ot_nurse', 'ORTHO'), staff(13302, 'ot_nurse', 'ORTHO'),
    staff(9003, 'orderly'), staff(9004, 'orderly'), staff(9005, 'orderly'),
  ];
  // orderlies on D work in minor OT, except the one named to work in main OT
  cfg.orderlyUnits = { motCodes: ['D'], mainHints: [], mainStaffIds: ['9001'] };
  dir.find((s) => s.staffId === '13003').orientationStart = '2026-11-01';
  const codes = {
    3001: 'D', 3002: 'D', 3003: 'D', 3004: 'D', 3005: 'D', 15001: 'D',
    5001: 'D', 13001: 'd', 13002: 'D', 13003: 'D', 7001: 'D', 7002: 'd', 8001: 'D',
    4101: 'E', 13101: 'E', 13102: 'E', 4201: 'N', 13201: 'n', 13202: 'N', 9001: 'D', 9002: 'n',
    8002: 'E', 8003: 'E', 13301: 'D', 13302: 'D', 9003: 'D', 9004: 'D', 9005: 'E',
  };
  const r = run(cfg, dir, codes);
  // minor OT staff in the evening are led by their own team leader, not the main OT one
  assert.deepEqual(ids(r.A, 'EVENING', 'mtl'), ['8002']);
  assert.equal(ids(r.A, 'EVENING', 'tl').length, 1);
  assert.notEqual(r.day.people.find((p) => p.staffId === ids(r.A, 'EVENING', 'tl')[0]).category, 'mot');
  // staff moved to Sick / Emergency Leave or C/Q on the day are not on duty
  r.A['13301'] = { area: 'SICK', role: 'staff', manual: true, order: 900 };
  r.A['13302'] = { area: 'COMP', role: 'staff', manual: true, order: 901 };
  r.A['8001'] = { area: 'MOT_TL', role: 'staff', manual: true, order: 902 }; // the MOT TL leads minor OT in the morning
  const c = census(r.day, { assignments: r.A }, cfg);
  const counts = (u) => Object.fromEntries(Object.entries(c[u]).map(([k, v]) => [k, v.count]));
  assert.deepEqual(counts('ot'), {
    hn: 1, dhn: 1, morningTl: 3, // main reception 2 + third floor 1 (the added extra counts as SN)
    morningSn: 4, morning12: 2, // D: 5001, 13002, 13003, 7001 (anaesthesia); d: 13001, 7002
    eveningTl: 1, eveningSn: 2, nightTl: 1, nightSn: 1, night12: 1, // night: N regular, n 12-hour
    // orderlies by shift: 9001 (D, named for main OT), 9005 (E), 9002 (n)
    ordMorning: 1, ordMorning12: 0, ordEvening: 1, ordNight: 0, ordNight12: 1, orderlies: 3,
    orientees: 1, total: 17, // nursing staff on duty (not the clerk, orderlies, sick or C/Q)
  }, JSON.stringify(c.ot));
  // minor OT has its own team leaders and census
  assert.deepEqual(counts('mot'), {
    hn: 0, dhn: 0, morningTl: 1, morningSn: 0, morning12: 0, eveningTl: 1, eveningSn: 1, nightTl: 0, nightSn: 0, night12: 0,
    ordMorning: 2, ordMorning12: 0, ordEvening: 0, ordNight: 0, ordNight12: 0, orderlies: 2, // 9003, 9004 (D)
    orientees: 0, total: 3,
  }, JSON.stringify(c.mot));
  assert.ok(!c.ot.morningSn.ids.includes('15001'), 'the clerk is not nursing staff');
  assert.deepEqual(c.ot.orientees.ids, ['13003']);
  const { shiftSummary } = await import('../shared/census.js');
  assert.equal(shiftSummary(c.ot, 'morning'), 'TL 3 · SN 4 · d 2');
  assert.equal(shiftSummary(c.ot, 'evening'), 'TL 1 · SN 2');
  // the sheet marks the orientee with *; the census is on its own sheet
  const book = readXlsx(buildDayXlsx({ day: r.day, alloc: { assignments: r.A }, status: 'draft', settings: cfg }));
  const cells = book[0].rows.flat();
  assert.ok(cells.some((x) => /\*/.test(x) && !/orientation/.test(x)), 'a name with *');
  assert.ok(cells.some((x) => /TL 1 · SN 2/.test(x)), 'evening summary');
  assert.equal(book[1].name, 'Census');
  assert.ok(book[1].rows.flat().includes('Minor OT'));
  assert.ok(cells.includes('D · MOT'), 'minor OT orderlies have their own row');
  const { orderlySummary } = await import('../shared/census.js');
  assert.equal(orderlySummary(c.ot), 'D 1 · d 0 · E 1 · n 1', 'orderlies by duty code (E and N only when on)');
  assert.equal(orderlySummary(c.mot, ''), 'D 2', 'minor OT: only the codes on duty');
  assert.ok(cells.some((x) => x.includes('D 1 · d 0 · E 1 · n 1  |  MOT D 2')), 'orderly census in Excel');
});
