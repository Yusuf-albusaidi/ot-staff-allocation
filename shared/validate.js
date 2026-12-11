// Validation and daily summary. Used live in the browser and again on the
// server before saving / publishing (the server result is authoritative).
//
// severity:
//   critical - conflict; blocks publishing until corrected
//   shortage - must be acknowledged by an authorised user before publishing
//   warning  - shown, does not block
import { SPECIAL_AREAS, specKey, fixedStaffIds } from './defaults.js';
import { NURSE_CATEGORIES, roomCapacity, placements, LONG_DAY_CODES } from './engine.js';

const MORNING_ONLY_AREAS = new Set(['HN', 'DHN', 'CLERK', 'REC_MAIN', 'REC_2F', 'REC_3F', 'MORNING']);
const STATUS_FOR_SECTION = { sick: 'SICK', course: 'COURSE', comp: 'COMP' };

export function validateDay(day, alloc, settings) {
  const issues = [];
  const addIssue = (severity, key, message, extra = {}) => issues.push({ severity, key, message, ...extra });
  const add = addIssue;
  const A = alloc.assignments || {};
  const people = new Map(day.people.map((p) => [p.staffId, p]));
  const rooms = new Map(day.rooms.map((r) => [r.id, r]));
  const label = (id) => {
    const p = people.get(id);
    return p ? `${p.displayName} (${id})` : id;
  };
  const areaName = (area) => (rooms.get(area) ? rooms.get(area).name : SPECIAL_AREAS[area] ? SPECIAL_AREAS[area].name : area);

  const P = placements(A);

  // --- per place (main places and hand-made second places) --------------------
  for (const a of P) {
    const id = a.staffId;
    const p = people.get(id);
    const where = areaName(a.area);
    // issue keys of a second place carry its area, so each can be acknowledged separately
    const add = (severity, key, message, extra) => addIssue(severity, a.secondary ? `${key}@${a.area}` : key, message, extra);
    if (a.secondary && p && !p.available) continue; // reported once, on the main place
    if (!p) {
      add('critical', `notonduty:${id}`, `${id} is assigned to ${where} but is not on the roster for this date. Add a duty code for this day or remove the assignment.`, { staffIds: [id], area: a.area });
      continue;
    }
    const room = rooms.get(a.area);
    if (!room && !SPECIAL_AREAS[a.area]) {
      add('critical', `badarea:${id}`, `${label(id)} is assigned to an unknown area "${a.area}".`, { staffIds: [id], area: a.area });
      continue;
    }
    // rooms and posts are for nurses: medical orderlies have their own box
    if (p.category === 'orderly' && !['ORDERLY', 'SICK', 'COURSE', 'COMP'].includes(a.area)) {
      add('critical', `orderly:${id}`, `${label(id)} is a medical orderly; orderlies are listed only in the Medical Orderlies box, not in ${where}.`, { staffIds: [id], area: a.area });
    }
    if (a.area === 'ORDERLY' && p.category !== 'orderly') add('warning', `notorderly:${id}`, `${label(id)} is not a medical orderly but is in the Medical Orderlies box.`, { staffIds: [id], area: a.area });
    if (room && room.noStaff) add('warning', `nostaff:${id}:${a.area}`, `${where} is used by the ${room.team} team with its own staff today, but ${label(id)} is placed there.`, { staffIds: [id], area: a.area });
    if (p.inactive) add('critical', `inactive:${id}`, `${label(id)} is marked inactive in the staff directory but is assigned to ${where}.`, { staffIds: [id], area: a.area });
    const statusArea = STATUS_FOR_SECTION[p.section];
    if (['excluded', 'off'].includes(p.section)) {
      add('critical', `leave:${id}`, `${label(id)} is ${p.section === 'off' ? 'off duty' : `on leave (${p.code})`} but is assigned to ${where}.`, { staffIds: [id], area: a.area });
    } else if (statusArea && a.area !== statusArea && !['NINE5', 'OTHER'].includes(a.area)) {
      add('critical', `status:${id}`, `${label(id)} has code ${p.code} but is assigned to ${where} instead of ${areaName(statusArea)}.`, { staffIds: [id], area: a.area });
    } else if (p.section === 'review') {
      add('critical', `review:${id}`, `${label(id)} has an unrecognised duty code "${p.code}" and cannot be assigned until it is corrected.`, { staffIds: [id], area: a.area });
    } else if ((p.section === 'evening' || p.section === 'night') && (room || MORNING_ONLY_AREAS.has(a.area))) {
      add('critical', `shift:${id}`, `${label(id)} is on ${p.section} duty (${p.code}) but is assigned to the morning area ${where}.`, { staffIds: [id], area: a.area });
    } else if (p.section === 'morning' && (a.area === 'EVENING' || a.area === 'NIGHT') && !(a.area === 'EVENING' && (settings.longDayCodes || LONG_DAY_CODES).includes(p.code))) {
      add('warning', `shiftm:${id}`, `${label(id)} is on morning duty (${p.code}) but listed in the ${where} section.`, { staffIds: [id], area: a.area });
    }
    if (room && !room.active) add('critical', `closed:${id}`, `${label(id)} is assigned to ${where}, which is closed today.`, { staffIds: [id], area: a.area });
    if (room && room.kind === 'or') {
      if (a.role === 'an' && p.category !== 'anaesthesia') add('warning', `ancat:${id}`, `${label(id)} is not anaesthesia staff but is in the A.N place of ${where}.`, { staffIds: [id], area: a.area });
      if ((a.role === 'tl' || a.role === 'nurse') && p.category === 'anaesthesia') add('warning', `nursecat:${id}`, `${label(id)} is anaesthesia staff but is in a nurse place of ${where}.`, { staffIds: [id], area: a.area });
      // mixing is allowed for spare places; it needs acknowledgement only when switched off in Settings
      if (settings.allowCrossSpecialty === false && !room.anySpecialty && (a.role === 'tl' || a.role === 'nurse') && p.category === 'ot_nurse' && room.specialty && p.specialty && specKey(room.specialty) !== specKey(p.specialty)) {
        add('shortage', `spec:${id}:${a.area}`, `${label(id)} (${p.specialty}) is in ${where}, a ${room.specialty} room (mixed specialty).`, { staffIds: [id], area: a.area });
      }
    }
  }

  // --- per room ---------------------------------------------------------------
  const unconfigured = [];
  for (const r of day.rooms) {
    const members = P.filter((a) => a.area === r.id).map((a) => [a.staffId, a]);
    const nurses = members.filter(([, a]) => a.role === 'tl' || a.role === 'nurse');
    const tls = members.filter(([, a]) => a.role === 'tl');
    const ans = members.filter(([, a]) => a.role === 'an');
    if (r.kind === 'single' && members.length > (r.places || 1)) add('critical', `single:${r.id}`, `${r.name} has ${members.length} staff; it takes ${r.places > 1 ? r.places : 'one'}${r.places > 1 ? '' : ' (an administrator can add places for the day)'}.`, { area: r.id });
    if (r.kind === 'single' && r.active && r.staffCategory && r.autoFill !== false && !members.length) {
      const what = !r.team ? r.name : specKey(r.team).includes(specKey(r.name)) ? r.team : `${r.name} (${r.team})`;
      add('shortage', `list:${r.id}`, `${what} list has no ${r.staffCategory === 'anaesthesia' ? 'anaesthesia ' : ''}staff (all ${r.staffCategory === 'anaesthesia' ? 'anaesthesia staff' : 'staff'} on duty may already be placed).`, { area: r.id });
    }
    if (r.kind === 'single' && r.staffCategory) {
      for (const [id] of members) {
        const p = people.get(id);
        if (p && p.category !== r.staffCategory) add('warning', `listcat:${id}:${r.id}`, `${label(id)} is in ${r.name}, which is normally staffed by ${r.staffCategory === 'anaesthesia' ? 'anaesthesia' : r.staffCategory} staff.`, { staffIds: [id], area: r.id });
      }
    }
    if (r.kind === 'endo' && nurses.length > 2) add('critical', `endo:${r.id}`, `${r.name} has ${nurses.length} nurses; it takes two.`, { area: r.id });
    if (r.kind !== 'or') {
      if (r.kind === 'recovery' && r.active && r.autoFill !== false && members.length < (Number(r.minStaff) || 0)) {
        add('shortage', `rr:${r.id}`, `${r.name} has ${members.length} of the minimum ${r.minStaff} staff.`, { area: r.id });
      }
      continue;
    }
    if (nurses.length > roomCapacity(r)) add('critical', `cap:${r.id}`, `${r.name} has ${nurses.length} OT nurses; the maximum is ${roomCapacity(r)}.`, { area: r.id });
    if (tls.length > 1) add('critical', `tl:${r.id}`, `${r.name} has ${tls.length} team leaders.`, { area: r.id });
    if (ans.length > 1) add('critical', `an2:${r.id}`, `${r.name} has ${ans.length} anaesthesia staff; one is expected.`, { area: r.id });
    if (!r.active || r.autoFill === false || r.noStaff) continue;
    if (!r.specialty && !r.anySpecialty && !nurses.length) {
      unconfigured.push(r);
      continue;
    }
    if (r.teamUnmapped) add('warning', `unmapped:${r.id}`, `${r.name}: team "${r.team}" has no nursing specialty in Settings.`, { area: r.id });
    const min = Number(r.minNurses) || 0;
    if (nurses.length < min) add('shortage', `min:${r.id}`, `${r.name} has ${nurses.length} OT nurse(s); the minimum is ${min}.`, { area: r.id });
    if (r.specialty && !r.anySpecialty && nurses.length) {
      const needSame = Math.min(roomCapacity(r), r.minSameSpecialty ?? 2);
      const same = nurses.filter(([id]) => people.get(id) && specKey(people.get(id).specialty) === specKey(r.specialty)).length;
      if (same < needSame) add('shortage', `same:${r.id}`, `${r.name} has ${same} ${r.specialty} nurse(s); at least ${needSame} of the room's own specialty are expected.`, { area: r.id });
    }
    if (nurses.length && !nurses.some(([id]) => people.get(id) && people.get(id).senior)) {
      add('shortage', `senior:${r.id}`, `${r.name} has no senior OT nurse.`, { area: r.id });
    }
    if (nurses.length && !tls.length) add('warning', `notl:${r.id}`, `${r.name} has no team leader.`, { area: r.id });
    if (r.needsAnaesthesia && !ans.length) add('shortage', `an:${r.id}`, `${r.name} has no anaesthesia staff.`, { area: r.id });
  }

  if (unconfigured.length) {
    const unmapped = unconfigured.filter((r) => r.team);
    add('shortage', `nospec:${unconfigured.map((r) => r.id).join(',')}`, `${unconfigured.length === 1 ? `${unconfigured[0].name} is` : `${unconfigured.length} rooms are`} open but have no specialty for today (${unconfigured.map((r) => r.name).join(', ')}), so they were not staffed.${unmapped.length ? ` Unmapped teams: ${unmapped.map((r) => r.team).join(', ')}.` : ''} Click a room heading to set today's team or close it, or configure the weekly plan in Settings.`, { areas: unconfigured.map((r) => r.id) });
  }

  // --- fixed administrative / reception staff ---------------------------------
  for (const [key, f] of Object.entries(day.weekend ? {} : settings.fixed || {})) { // weekend: no posts to fill
    if (!f || f.mode === 'none') continue;
    const ids = fixedStaffIds(f, day.date);
    const area = f.area || key;
    if (!ids.length) {
      add('warning', `fixedcfg:${key}`, `${f.label || key}: no designated staff configured in Settings.`, { area });
    }
    if (f.optional) continue; // e.g. a named person shown in "Others": nothing to report when away
    const unavailable = ids.filter((id) => {
      const p = people.get(id);
      return !p || p.section !== 'morning';
    });
    const assigned = P.filter((a) => a.area === area);
    if (!assigned.length) {
      add('shortage', `fixed:${key}`, `${f.label || key} is empty.${unavailable.length ? ` Designated: ${unavailable.map((id) => (people.get(id) ? `${people.get(id).displayName} (${people.get(id).code || 'not rostered'})` : `${id} (not rostered)`)).join(', ')}.` : ''}`, { area });
    } else if (f.mode === 'one' ? unavailable.length === ids.length && ids.length : unavailable.length) {
      add('warning', `fixedsub:${key}`, `${f.label || key}: designated staff unavailable (${unavailable.map((id) => (people.get(id) ? people.get(id).displayName : id)).join(', ')}); a replacement is assigned.`, { area });
    }
    const want = (f.mode === 'all' ? ids.filter((id) => !unavailable.includes(id)).length : 1) + (Number(f.extra) || 0);
    if (assigned.length && assigned.length < want) add('shortage', `fixedn:${key}`, `${f.label || key} has ${assigned.length} of ${want} staff.`, { area });
  }

  // --- one person in two places (allowed by hand only) --------------------------
  for (const [id, a] of Object.entries(A)) {
    const also = (a.also || []).filter((x) => !x.shift); // a 12-hour day senior leading the evening is expected
    if (!also.length) continue;
    const areas = [a.area, ...also.map((x) => x.area)];
    add('warning', `dual:${id}`, `${label(id)} covers ${areas.length} places: ${areas.map(areaName).join(' and ')}.`, { staffIds: [id], areas, dual: true });
  }

  // --- people not placed --------------------------------------------------------
  const unallocated = day.people.filter((p) => p.available && !A[p.staffId]);
  const motFree = unallocated.filter((p) => p.category === 'mot' && p.section === 'morning');
  const others = unallocated.filter((p) => !(p.category === 'mot' && p.section === 'morning'));
  if (others.length) add('shortage', 'unallocated', `${others.length} available staff are not allocated: ${others.map((p) => p.displayName).join(', ')}.`, { staffIds: others.map((p) => p.staffId) });
  if (motFree.length) add('warning', 'motfree', `${motFree.length} MOT (endoscopy) staff are not placed in an ENDO room.`, { staffIds: motFree.map((p) => p.staffId) });
  for (const p of day.people) {
    if (p.section === 'review' && !A[p.staffId]) add('shortage', `code:${p.staffId}`, `${label(p.staffId)} has an unrecognised roster code "${p.code}". Set the correct duty for this day.`, { staffIds: [p.staffId] });
    if (p.rosterConflict && !p.overridden) add('shortage', `conflict:${p.staffId}`, `${label(p.staffId)}: rosters disagree for this date (${p.rosterConflict}).`, { staffIds: [p.staffId] });
    if (p.category === 'unknown' && p.available) add('warning', `cat:${p.staffId}`, `${label(p.staffId)} has no staff category; set it in the Staff Directory.`, { staffIds: [p.staffId] });
  }
  const unverified = day.people.filter((p) => !p.verified && p.available);
  if (unverified.length) {
    add('warning', 'verify', `${unverified.length} staff on duty are newly detected and not yet verified in the Staff Directory${unverified.length <= 8 ? `: ${unverified.map((p) => p.displayName).join(', ')}` : ''}.`, { staffIds: unverified.map((p) => p.staffId) });
  }
  if (!day.weekend && P.some((a) => a.area === 'MORNING')) add('warning', 'morninglist', 'Staff are listed in the weekend morning shift, but this day uses the weekday layout with rooms.', { area: 'MORNING' });
  for (const [section, area] of [['morning', 'MORNING'], ['evening', 'EVENING'], ['night', 'NIGHT']]) {
    const inShift = P.filter((a) => a.area === area);
    if (inShift.length && !inShift.some((a) => a.role === 'tl')) add('warning', `shifttl:${area}`, `${areaName(area)} has no team leader.`, { area });
    const lead = inShift.find((a) => a.role === 'tl');
    if (area === 'EVENING' && lead && people.get(lead.staffId) && !people.get(lead.staffId).senior) {
      add('warning', 'eveningsenior', `${areaName(area)}: the team leader ${label(lead.staffId)} is not senior, and no senior OT nurse on a 12-hour day (d) is free to lead it.`, { area });
    }
    void section;
  }

  const order = { critical: 0, shortage: 1, warning: 2 };
  issues.sort((a, b) => order[a.severity] - order[b.severity]);
  return { issues, summary: summarize(day, alloc, issues) };
}

export function summarize(day, alloc, issues = []) {
  const A = alloc.assignments || {};
  const avail = day.people.filter((p) => p.available);
  const isPlaced = (p) => !!A[p.staffId];
  const count = (f) => day.people.filter(f).length;
  const areaOf = (p) => (A[p.staffId] ? A[p.staffId].area : null);
  const rr = new Set(day.rooms.filter((r) => r.kind === 'recovery').map((r) => r.id));
  const codes = {};
  for (const c of ['D', 'd', 'E', 'N', 'n']) codes[c] = count((p) => p.code === c);
  const shortageRooms = new Set(issues.filter((i) => i.severity !== 'warning' && i.area && day.rooms.some((r) => r.id === i.area && r.kind === 'or')).map((i) => i.area));
  return {
    available: avail.length,
    allocated: avail.filter(isPlaced).length,
    unallocated: avail.filter((p) => !isPlaced(p)).length,
    codes,
    anaesthesia: count((p) => p.available && p.category === 'anaesthesia'),
    recovery: count((p) => rr.has(areaOf(p))),
    mot: count((p) => p.available && p.category === 'mot'),
    orderlies: count((p) => p.available && p.category === 'orderly'),
    sick: count((p) => p.section === 'sick'),
    course: count((p) => p.section === 'course'),
    comp: count((p) => p.section === 'comp'),
    review: count((p) => p.section === 'review'),
    activeRooms: day.rooms.filter((r) => r.active && r.kind === 'or').length,
    roomsWithShortage: shortageRooms.size,
    critical: issues.filter((i) => i.severity === 'critical').length,
    shortages: issues.filter((i) => i.severity === 'shortage').length,
    warnings: issues.filter((i) => i.severity === 'warning').length,
  };
}

export { NURSE_CATEGORIES };
