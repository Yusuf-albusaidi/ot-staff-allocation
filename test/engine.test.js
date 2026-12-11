import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDay } from '../shared/day.js';
import { generateAllocation, nurseCount } from '../shared/engine.js';
import { validateDay } from '../shared/validate.js';
import { buildDisplayNames } from '../shared/names.js';
import { settings, staff, onlyRooms, room, SUNDAY } from './helpers.js';

function scenario({ dir, codes, cfg, alloc = {} }) {
  const duties = Object.fromEntries(Object.entries(codes).map(([id, code]) => [id, { code }]));
  const day = buildDay({ date: SUNDAY, settings: cfg, directory: dir, duties, alloc });
  const { assignments, notes } = generateAllocation(day, cfg, alloc);
  const v = validateDay(day, { ...alloc, assignments }, cfg);
  return { day, A: assignments, notes, v };
}
const inArea = (A, area, role) => Object.entries(A).filter(([, a]) => a.area === area && (!role || a.role === role)).map(([id]) => id);

test('OT rooms: max three nurses, senior team leader, specialty match, one anaesthesia each', () => {
  const cfg = onlyRooms(settings(), { OR1: 'Ortho', OR2: 'Ortho', OR3: 'Neuro' });
  room(cfg, 'EMERGENCY').active = false;
  const dir = [
    staff(5001, 'ot_nurse', 'Ortho'), staff(5002, 'ot_nurse', 'Ortho'), staff(13001, 'ot_nurse', 'Ortho'), staff(13002, 'ot_nurse', 'Ortho'),
    staff(13003, 'ot_nurse', 'Ortho'), staff(13004, 'ot_nurse', 'Ortho'), staff(13005, 'ot_nurse', 'Ortho'),
    staff(6001, 'ot_nurse', 'Neuro'), staff(14001, 'ot_nurse', 'Neuro'),
    ...[7001, 7002, 7003, 7004, 15001, 15002, 15003, 15004, 15005].map((id) => staff(id, 'anaesthesia', 'Anaesthesia/RR')),
  ];
  const codes = Object.fromEntries(dir.map((s) => [s.staffId, 'D']));
  const { A, v } = scenario({ dir, codes, cfg });
  for (const r of ['OR1', 'OR2', 'OR3']) {
    assert.ok(nurseCount(A, r) <= 3, `${r} has at most 3 OT nurses`);
    assert.equal(inArea(A, r, 'an').length, 1, `${r} has one anaesthesia staff`);
    assert.equal(inArea(A, r, 'tl').length, 1, `${r} has a team leader`);
  }
  assert.deepEqual(inArea(A, 'OR1', 'tl'), ['5001'], 'most senior Ortho nurse leads OR1');
  assert.deepEqual(inArea(A, 'OR2', 'tl'), ['5002'], 'second senior Ortho nurse leads OR2');
  // 7 ortho nurses, 6 places: exactly one ortho nurse left unallocated, not moved to the Neuro room
  assert.equal(nurseCount(A, 'OR1') + nurseCount(A, 'OR2'), 6);
  for (const id of inArea(A, 'OR3')) assert.ok(['13005', '6001', '14001', '7001', '7002', '7003', '7004', '15001', '15002', '15003', '15004', '15005'].includes(id));
  // the spare Ortho nurse fills the free third place of the Neuro room (2 Neuro nurses there)
  assert.equal(A['13005'].area, 'OR3');
  assert.deepEqual(inArea(A, 'OR3', 'tl'), ['6001'], 'the room\'s own specialty leads it');
  assert.equal(v.issues.filter((i) => i.severity === 'critical').length, 0);
});

test('anaesthesia pool: Main RR (4, senior/junior mix) and 3rd floor RR (2, most senior) before operating rooms', () => {
  const cfg = onlyRooms(settings(), { OR1: 'Ortho', OR2: 'Ortho' });
  room(cfg, 'EMERGENCY').active = false;
  const dir = [staff(5001, 'ot_nurse', 'Ortho'), staff(5002, 'ot_nurse', 'Ortho'),
    ...[7001, 7002, 7003, 15001, 15002, 15003, 15004].map((id) => staff(id, 'anaesthesia'))];
  const codes = Object.fromEntries(dir.map((s) => [s.staffId, 'D']));
  const { A, v } = scenario({ dir, codes, cfg });
  const main = inArea(A, 'RR_MAIN');
  assert.equal(main.length, 4);
  assert.deepEqual(main.sort(), ['15001', '15002', '7001', '7002'], 'alternates senior and junior');
  assert.deepEqual(inArea(A, 'RR_3F').sort(), ['15003', '7003'], 'third floor takes the most senior remaining');
  // one left for two rooms -> shortage reported
  assert.equal(inArea(A, 'OR1', 'an').length + inArea(A, 'OR2', 'an').length, 1);
  assert.ok(v.issues.some((i) => i.severity === 'shortage' && i.key.startsWith('an:')), 'missing anaesthesia reported');
});

test('recovery shortage is reported when the pool is too small', () => {
  const cfg = onlyRooms(settings(), {});
  room(cfg, 'EMERGENCY').active = false;
  const dir = [staff(7001, 'anaesthesia'), staff(15001, 'anaesthesia')];
  const { A, v } = scenario({ dir, codes: { 7001: 'D', 15001: 'D' }, cfg });
  assert.equal(inArea(A, 'RR_MAIN').length, 2);
  assert.ok(v.issues.some((i) => i.key === 'rr:RR_MAIN' && i.severity === 'shortage'));
  assert.ok(v.issues.some((i) => i.key === 'rr:RR_3F'));
});

test('duty codes: leave excluded, SL/R/C/Q boxes, evening and night sections, unknown codes held for review', () => {
  const cfg = onlyRooms(settings(), { OR1: 'Ortho' });
  room(cfg, 'EMERGENCY').active = false;
  const dir = ['L', 'ML', 'SL', 'R', 'C', 'Q', 'E', 'N', 'n', '/*', 'D', 'd', '/'].map((c, i) => staff(5000 + i, 'ot_nurse', 'Ortho'));
  const codes = Object.fromEntries(dir.map((s, i) => [s.staffId, ['L', 'ML', 'SL', 'R', 'C', 'Q', 'E', 'N', 'n', '/*', 'D', 'd', '/'][i]]));
  const { A, v, day } = scenario({ dir, codes, cfg });
  const where = (code) => A[Object.keys(codes).find((id) => codes[id] === code)];
  assert.equal(where('L'), undefined);
  assert.equal(where('ML'), undefined);
  assert.equal(where('/'), undefined);
  assert.equal(where('SL').area, 'SICK');
  assert.equal(where('R').area, 'COURSE');
  assert.equal(where('C').area, 'COMP');
  assert.equal(where('Q').area, 'COMP');
  assert.equal(where('E').area, 'EVENING');
  assert.equal(where('N').area, 'NIGHT');
  assert.equal(where('n').area, 'NIGHT');
  assert.equal(where('/*'), undefined, 'unknown code is never allocated automatically');
  assert.equal(where('D').area, 'OR1');
  assert.equal(where('d').area, 'OR1');
  assert.ok(v.issues.some((i) => i.key.startsWith('code:') && i.severity === 'shortage'));
  // L and ML never appear among the people shown on the day
  const shown = day.people.filter((p) => p.section !== 'excluded' && p.section !== 'off').map((p) => p.code);
  assert.ok(!shown.includes('L') && !shown.includes('ML'));
});

test('duty codes are case-sensitive', () => {
  const cfg = onlyRooms(settings({ shiftSections: { D: 'morning', d: 'evening', E: 'evening', N: 'night', n: 'night' } }), { OR1: 'Ortho' });
  room(cfg, 'EMERGENCY').active = false;
  const dir = [staff(5001, 'ot_nurse', 'Ortho'), staff(5002, 'ot_nurse', 'Ortho')];
  const { A } = scenario({ dir, codes: { 5001: 'D', 5002: 'd' }, cfg });
  assert.equal(A['5001'].area, 'OR1');
  assert.equal(A['5002'].area, 'EVENING');
});

test('manual placements are kept on regeneration and nobody is placed twice', () => {
  const cfg = onlyRooms(settings(), { OR1: 'Ortho', OR2: 'Ortho' });
  room(cfg, 'EMERGENCY').active = false;
  const dir = [5001, 5002, 13001, 13002, 13003].map((id) => staff(id, 'ot_nurse', 'Ortho'));
  const codes = Object.fromEntries(dir.map((s) => [s.staffId, 'D']));
  const alloc = { assignments: { 13003: { area: 'MRI', role: 'staff', manual: true, order: 1 } } };
  const { A } = scenario({ dir, codes, cfg, alloc });
  assert.equal(A['13003'].area, 'MRI');
  assert.equal(A['13003'].manual, true);
  const ids = Object.keys(A);
  assert.equal(new Set(ids).size, ids.length);
  // deterministic
  const again = scenario({ dir, codes, cfg, alloc }).A;
  assert.deepEqual(again, A);
});

test('specialty mixing can be switched off', () => {
  const cfg = onlyRooms(settings({ allowCrossSpecialty: false }), { OR1: 'Ortho' });
  room(cfg, 'EMERGENCY').active = false;
  const dir = [staff(5001, 'ot_nurse', 'Neuro'), staff(5002, 'ot_nurse', 'Neuro')];
  const codes = { 5001: 'D', 5002: 'D' };
  const strict = scenario({ dir, codes, cfg });
  assert.equal(nurseCount(strict.A, 'OR1'), 0);
  assert.ok(strict.v.issues.some((i) => i.key === 'unallocated'), 'unallocated staff are reported, not hidden');
  cfg.allowCrossSpecialty = true;
  assert.equal(nurseCount(scenario({ dir, codes, cfg }).A, 'OR1'), 2);
});

test('rooms without a specialty are not staffed and are reported; weekly plan and closures apply', () => {
  const cfg = onlyRooms(settings(), { OR1: null });
  room(cfg, 'OR1').specialty = null;
  room(cfg, 'EMERGENCY').active = false;
  const dir = [staff(5001, 'ot_nurse', 'Ortho')];
  let r = scenario({ dir, codes: { 5001: 'D' }, cfg });
  assert.equal(nurseCount(r.A, 'OR1'), 0);
  assert.ok(r.v.issues.some((i) => i.key.startsWith('nospec:')));
  cfg.roomSchedule = { OR1: { 0: 'Ortho team' } };
  cfg.teamSpecialty = { 'Ortho team': 'Ortho' };
  r = scenario({ dir, codes: { 5001: 'D' }, cfg });
  assert.equal(nurseCount(r.A, 'OR1'), 1, 'Sunday plan gives OR1 the Ortho team');
  cfg.teamClosures = [{ date: SUNDAY, team: 'ortho TEAM' }];
  r = scenario({ dir, codes: { 5001: 'D' }, cfg });
  assert.equal(r.day.rooms.find((x) => x.id === 'OR1').active, false, 'team closed that day closes the room');
});

test('fixed assignments: designated staff when available, warning and no false placement otherwise', () => {
  const cfg = onlyRooms(settings(), {});
  room(cfg, 'EMERGENCY').active = false;
  cfg.fixed.HN.staffIds = ['4001'];
  cfg.fixed.REC_MAIN.staffIds = ['4002', '4003'];
  cfg.fixed.REC_3F.staffIds = ['4004'];
  const dir = [staff(4001, 'ot_admin'), staff(4002, 'ot_admin'), staff(4003, 'ot_nurse', 'Gen'), staff(4004, 'ot_nurse', 'Ortho'), staff(4005, 'ot_admin')];
  const { A, v } = scenario({ dir, codes: { 4001: 'L', 4002: 'D', 4003: 'D', 4004: 'D', 4005: 'D' }, cfg });
  assert.equal(inArea(A, 'HN').length, 0, 'HN on leave is not placed');
  assert.ok(v.issues.some((i) => i.key === 'fixed:HN'));
  assert.deepEqual(inArea(A, 'REC_MAIN').sort(), ['4002', '4003'], 'Main Reception: both designated staff by default (Amal and Zuweina)');
  assert.deepEqual(inArea(A, 'REC_3F').sort(), ['4004', '4005'], 'designated plus one additional');
  assert.equal(inArea(A, 'REC_2F').length, 0, 'second floor stays empty');
  // set to "one of them" in Settings: the first available only
  cfg.fixed.REC_MAIN.mode = 'one';
  const one = scenario({ dir, codes: { 4001: 'L', 4002: 'D', 4003: 'D', 4004: 'D', 4005: 'D' }, cfg });
  assert.deepEqual(inArea(one.A, 'REC_MAIN'), ['4002']);
});

test('validation: conflicts block, wrong shifts and leave are critical', () => {
  const cfg = onlyRooms(settings(), { OR1: 'Ortho' });
  room(cfg, 'EMERGENCY').active = false;
  const dir = [5001, 5002, 5003, 5004, 5005].map((id) => staff(id, 'ot_nurse', 'Ortho'));
  const codes = { 5001: 'D', 5002: 'D', 5003: 'D', 5004: 'D', 5005: 'N' };
  const day = buildDay({ date: SUNDAY, settings: cfg, directory: dir, duties: Object.fromEntries(Object.entries(codes).map(([k, c]) => [k, { code: c }])), alloc: {} });
  const A = {
    5001: { area: 'OR1', role: 'tl' }, 5002: { area: 'OR1', role: 'nurse' }, 5003: { area: 'OR1', role: 'nurse' }, 5004: { area: 'OR1', role: 'nurse' },
    5005: { area: 'OR1', role: 'an' },
  };
  const { issues } = validateDay(day, { assignments: A }, cfg);
  assert.ok(issues.some((i) => i.key === 'cap:OR1' && i.severity === 'critical'), 'four nurses is a conflict');
  assert.ok(issues.some((i) => i.key === 'shift:5005' && i.severity === 'critical'), 'night staff in a morning room is a conflict');
  const onLeave = buildDay({ date: SUNDAY, settings: cfg, directory: dir, duties: { 5001: { code: 'L' } }, alloc: {} });
  const r2 = validateDay(onLeave, { assignments: { 5001: { area: 'OR1', role: 'tl' } } }, cfg);
  assert.ok(r2.issues.some((i) => i.key === 'notonduty:5001' || i.key === 'leave:5001'));
});

test('daily duty override moves staff to sick leave without touching the roster code', () => {
  const cfg = onlyRooms(settings(), { OR1: 'Ortho' });
  room(cfg, 'EMERGENCY').active = false;
  const dir = [staff(5001, 'ot_nurse', 'Ortho')];
  const alloc = { dutyOverrides: { 5001: { code: 'SL', reason: 'called in sick' } } };
  const { A, day } = scenario({ dir, codes: { 5001: 'D' }, cfg, alloc });
  assert.equal(A['5001'].area, 'SICK');
  const p = day.people.find((x) => x.staffId === '5001');
  assert.equal(p.rosterCode, 'D');
  assert.equal(p.code, 'SL');
});

test('display names: first name, then initial of the second name, then more', () => {
  const names = buildDisplayNames([
    { staffId: '1', fullName: 'Yusuf Al Busaidi' },
    { staffId: '2', fullName: 'YUSUF AL AMRI' },
    { staffId: '3', fullName: 'Mariam Said Hamed' },
    { staffId: '4', fullName: 'Mariam Said Khalfan' },
    { staffId: '5', fullName: 'Noor' },
    { staffId: '6', fullName: 'Al Waleed Said' },
    { staffId: '7', fullName: 'Sara X', displayName: 'Sara K' },
  ]);
  assert.equal(names.get('1'), 'Yusuf.B');
  assert.equal(names.get('2'), 'Yusuf.A');
  assert.equal(names.get('3'), 'Mariam.SH');
  assert.equal(names.get('4'), 'Mariam.SK');
  assert.equal(names.get('5'), 'Noor');
  assert.equal(names.get('6'), 'Al Waleed');
  assert.equal(names.get('7'), 'Sara K');
});
