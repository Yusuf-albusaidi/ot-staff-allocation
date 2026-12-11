// Builds the Excel version of the daily assignment sheet, keeping the room
// organisation and colours of the printed A4 sheet.
import { buildXlsx } from './xlsx.js';
import { areaMembers, multiPlaced } from '../shared/engine.js';
import { census, CENSUS_COLUMNS, CENSUS_UNITS, shiftSummary, MOT_SHIFT_TL, orderlyUnit, orderlySummary } from '../shared/census.js';

export const PALETTE = {
  main: { c: '1F3A5F', d: '0F2440', l: 'E6ECF3' },
  rr: { c: '4B3B8F', d: '33286B', l: 'ECEBF7' },
  mot: { c: '0F5F5C', d: '0A3F3D', l: 'E3F1F0' },
  dot: { c: '2F6B2F', d: '1F4A1F', l: 'E8F2E6' },
  special: { c: '7A2F5C', d: '561F40', l: 'F6E9F1' },
  status: { c: '475569', d: '273244', l: 'ECEFF3' },
  sick: { c: '9B1C1C', d: '9B1C1C', l: 'FCECEC' },
  evening: { c: 'B45309', d: '7C3A05', l: 'FBEFE3' },
  night: { c: '312E81', d: '1E1B4B', l: 'ECEAF8' },
  orderly: { c: '3F5F2A', d: '2C4320', l: 'EEF3E8' },
  pool: { c: '6B7280', d: '374151', l: 'F3F4F6' },
};
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function buildDayXlsx({ day, alloc, status, settings = {} }) {
  // Main OT, anaesthesia and minor OT are separate units of the OT department: listed apart
  const isAna = (p) => p.category === 'anaesthesia';
  const isMotStaff = (p) => p.category === 'mot';
  const A = alloc.assignments || {};
  // staffing census: a short summary in each shift section, the full census on its own sheet
  const cz = census(day, alloc, settings);
  const people = new Map(day.people.map((p) => [p.staffId, p]));
  const dual = multiPlaced(A);
  // people covering two places (set by hand) are marked wherever they appear
  // * = new staff in orientation; ×2 = covers two places
  const nm = (id) => `${people.get(id) ? people.get(id).displayName : id}${people.get(id) && people.get(id).orientee ? '*' : ''}${dual.has(id) ? ' ×2' : ''}`;
  const DUAL_FILL = 'FFE58A';
  const names = (area, role) => areaMembers(A, area, role).map((m) => nm(m.staffId));
  const room = (id) => day.rooms.find((r) => r.id === id);
  const W = 16; // columns used
  const rows = [];
  const merges = [];
  const heights = [];
  const put = (r, c, v, style) => {
    while (rows.length <= r) rows.push([]);
    rows[r][c] = { v, style };
  };
  const blankRow = (r, n = W) => {
    for (let c = 0; c < n; c++) if (!rows[r] || !rows[r][c]) put(r, c, '', {});
  };
  const head = (p) => ({ fill: p.c, color: 'FFFFFF', bold: true, align: 'center' });
  const hd = (p) => ({ fill: p.d, color: 'FFFFFF', bold: true });
  const lab = (p) => ({ fill: p.l, color: p.d, bold: true });
  const cell = (fill) => (fill ? { fill } : {});
  let r = 0;

  const [y, m, d] = day.date.split('-');
  put(r, 0, 'UNIVERSITY MEDICAL CITY · SULTAN QABOOS UNIVERSITY HOSPITAL — Operating Theater Daily Assignment', { bold: true, size: 13, color: '0F2440', noBorder: true });
  merges.push([r, 0, r, 10]);
  put(r, 11, status === 'final' ? 'PUBLISHED' : 'DRAFT', { bold: true, color: status === 'final' ? '2F6B2F' : '9B1C1C', noBorder: true, align: 'right' });
  merges.push([r, 11, r, 15]);
  r++;
  const hdr = [['Date', `${d}/${m}/${y}`], ['Day', WEEKDAYS[day.weekday]], ['HN', names('HN').join(', ')], ['DHN', names('DHN').join(', ')], ['Clerk', names('CLERK').join(', ')]];
  hdr.forEach(([k, v], i) => {
    put(r, i * 2, k, lab(PALETTE.main));
    put(r, i * 2 + 1, v, { fit: true });
  });
  put(r, 11, 'Main Reception', lab(PALETTE.main));
  put(r, 12, names('REC_MAIN').join(', '), {});
  merges.push([r, 12, r, 15]);
  r++;
  put(r, 11, '2nd Floor Reception', lab(PALETTE.main));
  put(r, 12, names('REC_2F').join(', '), {});
  merges.push([r, 12, r, 15]);
  r++;
  put(r, 11, '3rd Floor Reception', lab(PALETTE.main));
  put(r, 12, names('REC_3F').join(', '), {});
  merges.push([r, 12, r, 15]);
  r += 2;

  if (!day.weekend) {
    // Main OT
    const ors = day.rooms.filter((x) => x.section === 'main_ot' && x.kind === 'or');
    const P = PALETTE.main;
    put(r, 0, `MAIN OT\n${shiftSummary(cz.ot, 'morning')}`, hd(P));
    heights[r] = 26;
    ors.forEach((o, i) => put(r, i + 1, o.name, o.id === 'EMERGENCY' ? head(PALETTE.sick) : head(P)));
    put(r, ors.length + 1, 'SSN', head(P));
    r++;
    put(r, 0, 'Team', lab(P));
    ors.forEach((o, i) => put(r, i + 1, o.active && o.noStaff ? `${o.team || 'Outside team'} · own staff` : o.active ? [o.team, o.specialty && o.specialty !== o.team ? `(${o.specialty})` : '', o.carm ? '· C-arm' : ''].filter(Boolean).join(' ') || '' : 'CLOSED', o.active ? { fill: 'F3F5F8', size: 8, align: 'center' } : { fill: 'E5E7EB', size: 8, align: 'center', color: '6B7280' }));
    put(r, ors.length + 1, '', {});
    r++;
    const ssnStart = r;
    for (const [label, role, idx] of [['TL', 'tl', 0], ['Nurse 1', 'nurse', 0], ['Nurse 2', 'nurse', 1], ['A.N', 'an', 0]]) {
      put(r, 0, label, lab(P));
      ors.forEach((o, i) => {
        const list = names(o.id, role);
        const free = o.active && o.noStaff && !names(o.id).length;
        const v = free ? (label === 'TL' ? 'no OT staff needed' : '') : role === 'nurse' && idx === 1 ? list.slice(1).join(', ') : list[idx] || '';
        const isDual = v.includes(' ×2');
        put(r, i + 1, v, isDual ? { fill: DUAL_FILL, bold: true, fit: true } : free ? { ...cell('EEF1F5'), color: '9CA3AF', size: 8 } : { ...cell(o.id === 'EMERGENCY' ? PALETTE.sick.l : !o.active ? 'E5E7EB' : null), fit: true });
      });
      heights[r] = 18;
      r++;
    }
    put(ssnStart, ors.length + 1, names('SSN').join('\n'), {});
    for (let k = ssnStart + 1; k < r; k++) put(k, ors.length + 1, '', {});
    merges.push([ssnStart, ors.length + 1, r - 1, ors.length + 1]);
    r++;

    // Recovery
    const recs = day.rooms.filter((x) => x.section === 'recovery');
    put(r, 0, 'RECOVERY ROOM', hd(PALETTE.rr));
    merges.push([r, 0, r, 10]);
    blankRow(r, 11);
    r++;
    for (const rec of recs) {
      put(r, 0, rec.name, lab(PALETTE.rr));
      put(r, 1, names(rec.id).join(', '), {});
      merges.push([r, 1, r, 10]);
      blankRow(r, 11);
      r++;
    }
    r++;

    // MOT
    const endos = day.rooms.filter((x) => x.kind === 'endo');
    const M = PALETTE.mot;
    put(r, 0, `MOT\n${shiftSummary(cz.mot, 'morning')}`, hd(M));
    heights[r] = 26;
    endos.forEach((e, i) => {
      put(r, 1 + i * 2, e.active ? [e.name, e.team, e.carm ? 'C-arm' : ''].filter(Boolean).join(' · ') : `${e.name} · closed`, head(M));
      put(r, 2 + i * 2, '', head(M));
      merges.push([r, 1 + i * 2, r, 2 + i * 2]);
    });
    r++;
    put(r, 0, 'MOT TL', lab(M));
    put(r, 1, names('MOT_TL').join(', '), {});
    merges.push([r, 1, r, endos.length * 2]);
    blankRow(r, endos.length * 2 + 1);
    r++;
    for (const [label, role, idx] of [['Nurse 1', 'nurse', 0], ['Nurse 2', 'nurse', 1], ['A.N', 'an', 0]]) {
      put(r, 0, label, lab(M));
      endos.forEach((e, i) => {
        put(r, 1 + i * 2, names(e.id, role)[idx] || '', { fit: true });
        put(r, 2 + i * 2, '', {});
        merges.push([r, 1 + i * 2, r, 2 + i * 2]);
      });
      r++;
    }
    put(r, 0, 'MOT RR', lab(M));
    put(r, 1, names('MOT_RR').join(', '), {});
    merges.push([r, 1, r, endos.length * 2]);
    blankRow(r, endos.length * 2 + 1);
    r += 2;

    // DOT + MRI / Cath / IR
    const D = PALETTE.dot;
    put(r, 0, 'DOT', hd(D));
    put(r, 1, '', hd(D));
    merges.push([r, 0, r, 1]);
    const S = PALETTE.special;
    put(r, 3, 'MRI / CATH LAB / IR', hd(S));
    put(r, 4, '', hd(S));
    merges.push([r, 3, r, 4]);
    r++;
    const dotRows = [['DOT TL', 'DOT', 'tl', 0], ['Nurse 1', 'DOT', 'nurse', 0], ['Nurse 2', 'DOT', 'nurse', 1], ['A.N', 'DOT', 'an', 0], ['DOT RR', 'DOT_RR', null, -1]];
    const spRows = day.rooms.filter((x) => x.section === 'special');
    for (let i = 0; i < Math.max(dotRows.length, spRows.length); i++) {
      const dr = dotRows[i];
      if (dr) {
        put(r, 0, dr[0], lab(D));
        const list = names(dr[1], dr[2]);
        put(r, 1, dr[3] < 0 ? list.join(', ') : list[dr[3]] || '', dr[3] < 0 ? {} : { fit: true });
      }
      const sr = spRows[i];
      if (sr) {
        put(r, 3, sr.team ? `${sr.name} · ${sr.team}` : sr.name, lab(S));
        put(r, 4, !sr.active && !names(sr.id).length ? 'no list' : names(sr.id).join(', '), !sr.active && !names(sr.id).length ? { color: '9CA3AF', size: 8 } : {});
      }
      r++;
    }
    r++;
  }

  const statusBlock = () => {
    // Staff status
    const ST = PALETTE.status;
    const statusCols = [['9–5', 'NINE5'], ['Courses', 'COURSE'], ['Others', 'OTHER'], ['Sick / Emergency Leave', 'SICK'], ['C/Q', 'COMP']];
    put(r, 0, 'STAFF STATUS', hd(ST));
    statusCols.forEach(([t, a], i) => {
      put(r, 1 + i * 3, t, a === 'SICK' ? head(PALETTE.sick) : head(ST));
      put(r, 2 + i * 3, '', {});
      put(r, 3 + i * 3, '', {});
      merges.push([r, 1 + i * 3, r, 3 + i * 3]);
    });
    r++;
    const motIn = statusCols.some(([, a]) => areaMembers(A, a).some((x) => people.get(x.staffId) && isMotStaff(people.get(x.staffId))));
    for (const [label, test] of [['OR', (p) => !isAna(p) && !(motIn && isMotStaff(p))], motIn ? ['MOT', isMotStaff] : null, ['ANA', isAna]].filter(Boolean)) {
      put(r, 0, label, lab(ST));
      statusCols.forEach(([, a], i) => {
        const list = areaMembers(A, a).filter((x) => people.get(x.staffId) && test(people.get(x.staffId))).map((x) => `${nm(x.staffId)}${a === 'COMP' && people.get(x.staffId).code ? ` (${people.get(x.staffId).code})` : ''}`);
        put(r, 1 + i * 3, list.join(', '), a === 'SICK' ? { fill: PALETTE.sick.l } : {});
        put(r, 2 + i * 3, '', {});
        put(r, 3 + i * 3, '', {});
        merges.push([r, 1 + i * 3, r, 3 + i * 3]);
      });
      r++;
    }
    r++;
  };

  // Evening / Night
  // weekend / holiday: no rooms, the morning shift is listed like the others (with a MOT row when needed)
  const shiftBlock = (title, area, Pal, part) => {
    const isMot = (p) => p.category === 'mot';
    const mot = areaMembers(A, area).some((x) => people.get(x.staffId) && isMot(people.get(x.staffId)));
    put(r, 0, title, hd(Pal));
    put(r, 1, 'Team Leader', head(Pal));
    put(r, 2, `Staff on Duty      (${shiftSummary(cz.ot, part)}${mot ? `  |  MOT ${shiftSummary(cz.mot, part)}` : ''})`, head(Pal));
    merges.push([r, 2, r, 15]);
    blankRow(r);
    r++;
    // a 12-hour day senior leading the evening is shown with her code (d)
    const lead = (role) => areaMembers(A, area, role).map((x) => `${nm(x.staffId)}${x.shift && people.get(x.staffId) ? ` (${people.get(x.staffId).code})` : ''}`).join(', ');
    // minor OT is led apart: its own row and team leader
    const groups = [['OR', (p) => !isAna(p) && !isMot(p), 'tl'], ['ANA / RR', isAna, null], mot ? ['MOT', isMot, MOT_SHIFT_TL] : null].filter(Boolean);
    for (const [label, test, role] of groups) {
      put(r, 0, label, lab(Pal));
      put(r, 1, role ? lead(role) : '', role ? { fit: true } : {});
      const list = areaMembers(A, area, 'staff').filter((x) => people.get(x.staffId) && test(people.get(x.staffId))).map((x) => `${nm(x.staffId)} (${people.get(x.staffId).code})`);
      put(r, 2, list.join(', '), {});
      merges.push([r, 2, r, 15]);
      blankRow(r);
      r++;
    }
    r++;
  };
  if (day.weekend) {
    shiftBlock('MORNING SHIFT', 'MORNING', PALETTE.main, 'morning');
    shiftBlock('EVENING SHIFT', 'EVENING', PALETTE.evening, 'evening');
    shiftBlock('NIGHT SHIFT', 'NIGHT', PALETTE.night, 'night');
    statusBlock();
  } else {
    statusBlock();
    shiftBlock('EVENING SHIFT', 'EVENING', PALETTE.evening, 'evening');
    shiftBlock('NIGHT SHIFT', 'NIGHT', PALETTE.night, 'night');
  }

  // Medical orderlies
  const O = PALETTE.orderly;
  const ord = areaMembers(A, 'ORDERLY');
  const unitOfOrd = (x) => (people.get(x.staffId) ? orderlyUnit(people.get(x.staffId), settings) : 'ot');
  put(r, 0, 'MEDICAL ORDERLIES', hd(O));
  put(r, 1, `Staff on Duty      (${orderlySummary(cz.ot)}${cz.mot.orderlies.count ? `  |  MOT ${orderlySummary(cz.mot, '')}` : ''})`, hd(O));
  merges.push([r, 1, r, 15]);
  blankRow(r);
  r++;
  // orderlies who work in minor OT are listed in rows of their own
  for (const [unit, code] of ['ot', 'mot'].flatMap((u) => ['D', 'd', 'E', 'N', 'n'].map((c) => [u, c]))) {
    const list = ord.filter((x) => people.get(x.staffId) && people.get(x.staffId).code === code && unitOfOrd(x) === unit).map((x) => `${nm(x.staffId)}${x.post ? ` → ${x.post}` : ''}`);
    if (!list.length) continue;
    put(r, 0, unit === 'mot' ? `${code} · MOT` : code, lab(O));
    put(r, 1, list.join(', '), {});
    merges.push([r, 1, r, 15]);
    blankRow(r);
    r++;
  }
  r++;

  put(r, 0, '* = in orientation (new to OT) · the full staffing census is on the "Census" sheet', { size: 8, color: '6B7280', noBorder: true });
  merges.push([r, 0, r, 8]);
  r += 2;

  // Unallocated
  const un = day.people.filter((p) => p.available && !A[p.staffId]);
  if (un.length) {
    put(r, 0, `UNALLOCATED (${un.length})`, hd(PALETTE.pool));
    put(r, 1, '', hd(PALETTE.pool));
    merges.push([r, 0, r, 1]);
    r++;
    const groups = new Map();
    for (const p of un) {
      const k = `${p.category === 'ot_nurse' ? p.specialty || 'OT' : p.category} · ${p.code}`;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(p.displayName);
    }
    for (const [k, list] of groups) {
      put(r, 0, k, lab(PALETTE.pool));
      put(r, 1, list.join(', '), {});
      merges.push([r, 1, r, 15]);
      blankRow(r);
      r++;
    }
  }

  if (dual.size) {
    r++;
    put(r, 0, '×2 = covers two places (set by hand): ' + [...dual.keys()].map((id) => `${people.get(id) ? people.get(id).displayName : id} (${dual.get(id).map((a) => (room(a) ? room(a).name : a)).join(' + ')})`).join('; '), { fill: DUAL_FILL, bold: true });
    merges.push([r, 0, r, 15]);
    blankRow(r);
    r++;
  }

  const widths = [16, ...new Array(15).fill(11)];
  return buildXlsx([
    { name: `Allocation ${day.date}`, rows, merges, widths, heights },
    censusSheet(day, cz, nm, status),
  ]);
}

/** the staffing census on its own sheet: counts for main OT & anaesthesia and for minor OT, with names */
function censusSheet(day, cz, nm, status) {
  const rows = [];
  const merges = [];
  const put = (r, c, v, style) => {
    while (rows.length <= r) rows.push([]);
    rows[r][c] = { v, style };
  };
  const S = PALETTE.status;
  const [y, m, d] = day.date.split('-');
  let r = 0;
  put(r, 0, `STAFFING CENSUS — ${WEEKDAYS[day.weekday]} ${d}/${m}/${y}${status === 'final' ? '' : ' (draft)'}`, { bold: true, size: 12, color: '0F2440', noBorder: true });
  merges.push([r, 0, r, 4]);
  r += 2;
  put(r, 0, '', { fill: S.d });
  CENSUS_UNITS.forEach(([, title], i) => put(r, 1 + i, title, { fill: S.d, color: 'FFFFFF', bold: true, align: 'center' }));
  CENSUS_UNITS.forEach(([, title], i) => put(r, 3 + i, `Names — ${title}`, { fill: S.d, color: 'FFFFFF', bold: true }));
  r++;
  const shows = CENSUS_UNITS.map(([, , cols]) => new Set(cols.map(([, , k]) => k)));
  let group = null;
  for (const [g, label, k] of CENSUS_COLUMNS) {
    if (g && g !== group) {
      put(r, 0, g.toUpperCase(), { fill: S.c, color: 'FFFFFF', bold: true });
      for (let c = 1; c <= 4; c++) put(r, c, '', { fill: S.c });
      merges.push([r, 0, r, 4]);
      r++;
    }
    group = g;
    const tot = k === 'total' ? { fill: S.l } : {};
    put(r, 0, label, { fill: S.l, color: S.d, bold: true });
    CENSUS_UNITS.forEach(([u], i) => put(r, 1 + i, shows[i].has(k) ? cz[u][k].count : '–', { bold: true, align: 'center', ...tot }));
    CENSUS_UNITS.forEach(([u], i) => put(r, 3 + i, shows[i].has(k) && k !== 'total' ? cz[u][k].ids.map(nm).join(', ') : '', { size: 8, ...tot }));
    r++;
  }
  r++;
  put(r, 0, 'Sick / Emergency Leave, C/Q and Courses are not counted. * = in orientation (new to OT).', { size: 8, color: '6B7280', noBorder: true });
  merges.push([r, 0, r, 4]);
  return { name: 'Census', rows, merges, widths: [18, 14, 12, 60, 40] };
}
