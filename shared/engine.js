// Deterministic rule-based allocation engine.
// Same input -> same output. No randomness, no external services.
//
// Assignments are stored per staff member ({ [staffId]: { area, role, ... } }),
// so one person has one main place: moving them replaces the old place.
// A team leader may also give a person a second place by hand
// ({ ..., also: [{ area, role, order }] }), e.g. one nurse covering two rooms.
// The engine never does this itself, and the sheet highlights such names.

import { specKey, SPECIAL_AREAS, fixedStaffIds } from './defaults.js';

export const NURSE_CATEGORIES = new Set(['ot_nurse', 'ot_admin']);
export const MORNING_AREAS_EXCLUDED = new Set(['EVENING', 'NIGHT', 'SICK', 'COURSE', 'COMP', 'ORDERLY']);

export function roomCapacity(room) {
  return Math.min(Number(room.maxNurses) || 3, 3);
}

/** Every place on the sheet: main places plus hand-made second places (secondary: true). */
export function placements(assignments) {
  const out = [];
  for (const [id, a] of Object.entries(assignments || {})) {
    out.push({ staffId: id, ...a, secondary: false });
    for (const x of a.also || []) {
      // shift: a 12-hour day (d) senior who also leads the evening shift (made by Generate)
      out.push({ staffId: id, area: x.area, role: x.role, order: x.order ?? a.order, manual: x.shift ? !!a.manual : true, secondary: true, ...(x.shift ? { shift: true } : {}) });
    }
  }
  return out;
}

export function areaMembers(assignments, area, role) {
  return placements(assignments)
    .filter((m) => m.area === area && (!role || m.role === role))
    .sort((x, y) => (x.order ?? 0) - (y.order ?? 0) || x.staffId.localeCompare(y.staffId) || Number(x.secondary) - Number(y.secondary));
}

/**
 * How much a person has worked in an area recently: yesterday counts most.
 * @param {{date: string, area: string}[]} entries previous places of one person
 */
export function rotationScore(entries, area, date, days = 14) {
  if (!entries || !entries.length) return 0;
  const t = Date.parse(`${date}T00:00:00Z`);
  let s = 0;
  for (const e of entries) {
    if (e.area !== area) continue;
    const age = Math.round((t - Date.parse(`${e.date}T00:00:00Z`)) / 864e5);
    if (age >= 1 && age <= days) s += days + 1 - age;
  }
  return s;
}

export function nurseCount(assignments, area) {
  return placements(assignments).filter((a) => a.area === area && (a.role === 'tl' || a.role === 'nurse')).length;
}

/** staffId -> list of areas, for people placed in more than one place by hand
 * (a 12-hour day senior leading the evening shift is expected and not listed). */
export function multiPlaced(assignments) {
  const out = new Map();
  for (const [id, a] of Object.entries(assignments || {})) {
    const also = (a.also || []).filter((x) => !x.shift);
    if (also.length) out.set(id, [a.area, ...also.map((x) => x.area)]);
  }
  return out;
}

export const LONG_DAY_CODES = ['d']; // 12-hour day: covers the morning and the evening

/**
 * @param {ReturnType<import('./day.js').buildDay>} day
 * @param {object} settings
 * @param {object} alloc existing allocation document (manual assignments are kept)
 * @param {{preserveManual?: boolean}} [opts]
 */
export function generateAllocation(day, settings, alloc = {}, opts = {}) {
  const preserveManual = opts.preserveManual !== false;
  const A = {};
  const notes = [];
  let order = 0;
  const byId = new Map(day.people.map((p) => [p.staffId, p]));

  if (preserveManual) {
    for (const [id, a] of Object.entries(alloc.assignments || {})) {
      if (!a.manual) continue;
      if (!byId.has(id)) {
        notes.push(`Manual assignment of ${id} dropped: not on duty this day.`);
        continue;
      }
      A[id] = { ...a };
      order = Math.max(order, (a.order ?? 0) + 1);
    }
  }
  const free = (p) => !A[p.staffId];
  const place = (p, area, role, extra = {}) => {
    A[p.staffId] = { area, role, manual: false, order: order++, ...extra };
  };
  const occ = (area, role) => placements(A).filter((a) => a.area === area && (!role || a.role === role)).length;
  const people = day.people; // sorted most senior first

  // Evening shift without a senior team leader: the most senior OT nurse on a 12-hour
  // day (d) also leads the evening, as she covers both shifts (keeps her morning place).
  function eveningLead() {
    const inShift = placements(A).filter((a) => a.area === 'EVENING');
    if (!inShift.length) return;
    const tl = inShift.find((a) => a.role === 'tl');
    if (tl && (tl.manual || (byId.get(tl.staffId) && byId.get(tl.staffId).senior))) return;
    const longDay = new Set(settings.longDayCodes || LONG_DAY_CODES);
    const posts = new Set(['HN', 'DHN', 'CLERK', 'REC_MAIN', 'REC_2F', 'REC_3F', 'SSN', 'OTHER']);
    const lead = people.find((p) => p.available && p.section === 'morning' && longDay.has(p.code) && p.senior
      && p.category === 'ot_nurse' && !(A[p.staffId] && (A[p.staffId].manual || posts.has(A[p.staffId].area))));
    if (!lead) return;
    if (tl) A[tl.staffId].role = 'staff'; // the junior team leader stays in the evening shift
    if (A[lead.staffId]) A[lead.staffId].also = [...(A[lead.staffId].also || []), { area: 'EVENING', role: 'tl', order: order++, shift: true }];
    else place(lead, 'EVENING', 'tl');
  }

  // Minor OT is led apart: when its staff work in a shift, the most senior of them leads them
  function motShiftLead(area) {
    if (occ(area, 'mtl')) return;
    const lead = people.find((p) => p.category === 'mot' && A[p.staffId] && A[p.staffId].area === area && A[p.staffId].role === 'staff' && !A[p.staffId].manual);
    if (lead) A[lead.staffId].role = 'mtl';
  }

  // 1. Staff status boxes (sick leave, courses, compensation)
  for (const p of people) {
    if (!free(p)) continue;
    if (p.section === 'sick') place(p, 'SICK', 'staff');
    else if (p.section === 'course') place(p, 'COURSE', 'staff');
    else if (p.section === 'comp') place(p, 'COMP', 'staff');
  }

  // 2. Medical orderlies -> their own box (all shifts)
  for (const p of people) {
    if (free(p) && p.available && p.category === 'orderly') place(p, 'ORDERLY', 'staff');
  }

  // 3. Evening and night staff -> their shift sections, most senior OT nurse leads
  for (const [section, area] of [['evening', 'EVENING'], ['night', 'NIGHT']]) {
    for (const p of people) if (free(p) && p.section === section) place(p, area, 'staff');
    if (!occ(area, 'tl')) {
      const lead = people.find((p) => A[p.staffId] && A[p.staffId].area === area && !A[p.staffId].manual && NURSE_CATEGORIES.has(p.category));
      if (lead) A[lead.staffId].role = 'tl';
    }
  }
  motShiftLead('EVENING');
  motShiftLead('NIGHT');

  const morning = (p) => free(p) && p.section === 'morning';
  const rooms = day.rooms.filter((r) => r.active).sort((a, b) => (a.priority ?? 999) - (b.priority ?? 999));

  // 4. Fixed posts (HN, DHN, clerk, receptions, named people in "Others" …)
  const fixed = settings.fixed || {};
  for (const [key, f] of Object.entries(fixed)) {
    if (!f || f.mode === 'none') continue;
    const area = f.area || key;
    const single = SPECIAL_AREAS[area] && SPECIAL_AREAS[area].kind === 'single';
    if (!SPECIAL_AREAS[area] && !rooms.some((r) => r.id === area)) continue; // e.g. SSN room switched off
    if (f.mode === 'one' && Object.values(A).some((a) => a.area === area && (a.fixed === key || single))) continue;
    if (single && occ(area)) continue;
    let placed = 0;
    for (const id of fixedStaffIds(f, day.date)) {
      const p = byId.get(id);
      if (!p || !morning(p)) continue;
      place(p, area, 'staff', { fixed: key });
      placed++;
      if (f.mode === 'one' || single) break;
    }
    if (!placed && fixedStaffIds(f, day.date).length && !f.optional && !day.weekend) notes.push(`${f.label || key}: designated staff not available.`);
  }

  // Weekend / holiday: no rooms. Everyone on morning duty is listed in the morning shift,
  // led by the most senior OT nurse.
  if (day.weekend) {
    for (const p of people) if (morning(p)) place(p, 'MORNING', 'staff');
    if (!occ('MORNING', 'tl')) {
      const inShift = people.filter((p) => A[p.staffId] && A[p.staffId].area === 'MORNING' && !A[p.staffId].manual);
      const lead = inShift.find((p) => p.category === 'ot_nurse') || inShift.find((p) => NURSE_CATEGORIES.has(p.category));
      if (lead) A[lead.staffId].role = 'tl';
    }
    motShiftLead('MORNING');
    eveningLead();
    return { assignments: A, notes };
  }

  // rotation: prefer people who have not been in this room recently
  const history = opts.history || {};
  const score = (p, area) => rotationScore(history[p.staffId], area, day.date, Number(settings.rotationDays) || 14);
  /** best candidate for an area: lowest rotation score, then most senior */
  const best = (cands, area, prefer) => {
    let pool = cands;
    if (prefer === 'senior' || prefer === 'junior') {
      const want = cands.filter((p) => p.senior === (prefer === 'senior'));
      if (want.length) pool = want;
    }
    let pick = null;
    let low = Infinity;
    for (const p of pool) {
      const sc = score(p, area);
      if (sc < low) { pick = p; low = sc; } // people are sorted by seniority: ties keep the most senior
    }
    return pick;
  };

  // 5a. MOT (minor OT / endoscopy): a team leader, then up to 2 MOT staff per room with a list.
  //     Main OT, anaesthesia and minor OT are separate units: each is staffed by its own staff.
  const endoRooms = rooms.filter((r) => r.kind === 'endo' && r.autoFill && r.team);
  if (endoRooms.length) {
    const motPool = () => people.filter((p) => morning(p) && p.category === 'mot');
    const tlRoom = rooms.find((r) => r.id === 'MOT_TL' && r.autoFill);
    if (tlRoom && !occ('MOT_TL')) {
      const lead = best(motPool(), 'MOT_TL', 'senior');
      if (lead) place(lead, 'MOT_TL', 'staff');
    }
    let progress = true;
    while (progress) {
      progress = false;
      for (const r of endoRooms) {
        if (occ(r.id, 'nurse') >= 2) continue;
        const p = best(motPool(), r.id);
        if (p) { place(p, r.id, 'nurse'); progress = true; }
      }
    }
  }

  // 5. Anaesthesia / recovery pool: recovery rooms first, then one per OR
  const anPool = () => people.filter((p) => morning(p) && p.category === 'anaesthesia');
  const recRooms = rooms.filter((r) => r.kind === 'recovery' && r.autoFill && (Number(r.minStaff) || 0) > 0);
  for (const r of recRooms) {
    let need = (Number(r.minStaff) || 0) - occ(r.id);
    let wantSenior = true;
    while (need > 0) {
      const pool = anPool();
      if (!pool.length) break;
      const pick = r.pick === 'mix' ? best(pool, r.id, wantSenior ? 'senior' : 'junior') : best(pool, r.id, 'senior');
      wantSenior = !wantSenior;
      place(pick, r.id, 'staff');
      need--;
    }
  }
  const orRooms = rooms.filter((r) => r.kind === 'or' && r.autoFill);
  // only rooms that will run: with a specialty, open to any specialty, or already staffed by hand
  const runnable = (r) => r.specialty || r.anySpecialty || nurseCount(A, r.id) > 0;
  for (const r of orRooms) {
    if (!r.needsAnaesthesia || occ(r.id, 'an') || !runnable(r)) continue;
    const pick = best(anPool(), r.id);
    if (pick) place(pick, r.id, 'an');
  }
  // lists outside the theatres (MRI, Cath Lab, IR): their staff category, one place unless set otherwise
  // (open only on days a patient needs anaesthesia: from the timetable, or opened for the day)
  for (const r of rooms.filter((x) => x.kind === 'single' && x.autoFill && x.staffCategory)) {
    while (occ(r.id) < (r.places || 1)) {
      const pick = best(r.staffCategory === 'anaesthesia' ? anPool() : people.filter((p) => morning(p) && p.category === r.staffCategory), r.id);
      if (!pick) break;
      place(pick, r.id, 'staff');
    }
  }

  // 6. OT nurses
  //    a. every specialty room: a senior team leader and at least 2 of its own specialty
  //    b. emergency / open rooms up to their minimum (preferred specialty first)
  //    c. remaining places: own specialty first, then spare nurses of other specialties
  //    Within these limits people rotate between rooms (see rotationScore).
  const spare = () => people.filter((p) => morning(p) && p.category === 'ot_nurse');
  const own = (r) => (p) => !!r.specialty && specKey(p.specialty) === specKey(r.specialty);
  const ownCount = (r) => placements(A).filter((a) => a.area === r.id && (a.role === 'tl' || a.role === 'nurse') && byId.get(a.staffId) && own(r)(byId.get(a.staffId))).length;
  const seniorIn = (r) => placements(A).some((a) => a.area === r.id && (a.role === 'tl' || a.role === 'nurse') && byId.get(a.staffId) && byId.get(a.staffId).senior);
  const add = (r, cands) => {
    if (!cands.length) return false;
    // the first person is the team leader (a senior when possible); a senior-led room takes juniors next
    const prefer = !occ(r.id, 'tl') || !seniorIn(r) ? 'senior' : 'junior';
    const p = best(cands, r.id, prefer);
    place(p, r.id, occ(r.id, 'tl') ? 'nurse' : 'tl');
    return true;
  };
  /** round-robin: one person per room per pass, so scarce staff are shared out */
  const rounds = (list, wants, candsFor) => {
    let progress = true;
    while (progress) {
      progress = false;
      for (const r of list) if (wants(r) && add(r, candsFor(r))) progress = true;
    }
  };
  const cap = (r) => roomCapacity(r);
  const specRooms = orRooms.filter((r) => r.specialty && !r.anySpecialty);
  const openRooms = orRooms.filter((r) => r.anySpecialty);
  const minSame = (r) => Math.min(cap(r), r.minSameSpecialty ?? 2);
  const minOpen = (r) => Math.min(cap(r), Number(r.minNurses) || 0);
  const cross = settings.allowCrossSpecialty !== false;

  rounds(specRooms, (r) => ownCount(r) < minSame(r) && nurseCount(A, r.id) < cap(r), (r) => spare().filter(own(r)));
  // open rooms with a preferred specialty (the gynae Emergency room) take their own first
  rounds(openRooms, (r) => nurseCount(A, r.id) < minOpen(r), (r) => spare().filter(own(r)));
  rounds(openRooms, (r) => nurseCount(A, r.id) < minOpen(r), () => spare());
  // a fixed post whose designated person is away (e.g. SSN): a spare senior OT nurse covers
  for (const [key, f] of Object.entries(fixed)) {
    if (!f || f.mode === 'none' || f.fallback !== 'senior') continue;
    const area = f.area || key;
    if (f.fallbackDays && !f.fallbackDays.includes(day.weekday)) continue;
    if (!SPECIAL_AREAS[area] && !rooms.some((r) => r.id === area)) continue;
    if (occ(area)) continue;
    const cover = best(spare().filter((p) => p.senior), area) || best(spare(), area, 'senior');
    if (cover) place(cover, area, 'staff', { fixed: key, cover: true });
  }
  rounds(specRooms, (r) => nurseCount(A, r.id) < cap(r), (r) => spare().filter(own(r)));
  rounds(openRooms, (r) => nurseCount(A, r.id) < cap(r), (r) => spare().filter(own(r)));
  rounds(orRooms.filter((r) => r.anySpecialty || (r.specialty && cross)), (r) => nurseCount(A, r.id) < cap(r), () => spare());

  // a room whose team leader slot is empty: promote its most senior nurse
  for (const r of orRooms) {
    if (occ(r.id, 'tl')) continue;
    const members = Object.entries(A).filter(([, a]) => a.area === r.id && a.role === 'nurse' && !a.manual);
    if (!members.length) continue;
    members.sort((x, y) => byId.get(x[0]).rank - byId.get(y[0]).rank);
    A[members[0][0]].role = 'tl';
  }

  // 7. Additional staff for receptions (e.g. 3rd floor: designated + one more)
  for (const key of ['REC_MAIN', 'REC_3F']) {
    const f = fixed[key];
    const extra = f ? Number(f.extra) || 0 : 0;
    const have = Object.values(A).filter((a) => a.area === key && !a.fixed).length;
    for (let i = have; i < extra; i++) {
      const p = people.find((q) => morning(q) && q.category === 'ot_admin') || people.find((q) => morning(q) && q.category === 'ot_nurse');
      if (!p) {
        notes.push(`${f.label || key}: no remaining staff for the additional place.`);
        break;
      }
      place(p, key, 'staff', { autoExtra: true });
    }
  }

  eveningLead();
  return { assignments: A, notes };
}
