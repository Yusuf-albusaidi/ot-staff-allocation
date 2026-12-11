// Daily allocation page: the A4 assignment sheet, editable.
import { h, clear, toast, modal, confirmDialog, spinner, fmtDate, fmtTime, addDays, download, select } from './ui.js';
import { get, put, post, api, ApiError } from './api.js';
import { state, can, go, setLeaveGuard } from './app.js';
import { buildDay } from '/shared/day.js';
import { generateAllocation, areaMembers, roomCapacity, multiPlaced } from '/shared/engine.js';
import { validateDay } from '/shared/validate.js';
import { census, CENSUS_COLUMNS, CENSUS_UNITS, shiftSummary, shiftSummaryIds, MOT_SHIFT_TL, orderlyUnit, orderlySummary, ORDERLY_CODES } from '/shared/census.js';
import { SPECIAL_AREAS, specKey } from '/shared/defaults.js';

const CODES = [['D', 'D – day (7 h)'], ['d', 'd – 12 h day'], ['E', 'E – evening'], ['N', 'N – night'], ['n', 'n – 12 h night'], ['SL', 'SL – sick leave'], ['R', 'R – course'], ['C', 'C – compensated off'], ['Q', 'Q – compensated off'], ['L', 'L – annual leave'], ['ML', 'ML – maternity leave'], ['/', '/ – off']];
const STATUS_CODE = { SICK: 'SL', COURSE: 'R' };
const SPEC_COLORS = ['#2563eb', '#0d9488', '#9333ea', '#c2410c', '#be123c', '#4d7c0f', '#0369a1', '#a16207', '#7c3aed', '#047857', '#b91c1c', '#475569'];
const CATS = { ot_nurse: 'OT nurses', ot_admin: 'OT management', anaesthesia: 'Anaesthesia / RR', mot: 'MOT – Endoscopy', orderly: 'Medical orderlies', unknown: 'Uncategorised' };

let S = null;
let root = null;

export async function render(main, [dateArg]) {
  root = main;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(dateArg || '') ? dateArg : state.tomorrow;
  if (!dateArg) history.replaceState(null, '', `#/day/${date}`);
  clear(main, spinner('Loading allocation…'));
  await load(date);
}

async function load(date, keepView) {
  const res = await get(`/api/day/${date}`);
  S = {
    date,
    res,
    settings: res.settings || null,
    data: structuredClone(res.data || { assignments: {} }),
    version: res.version || 0,
    status: res.status,
    canEdit: !!res.canEdit,
    readOnly: !res.canEdit,
    undo: [],
    redo: [],
    dirty: false,
    selected: null,
    showIssues: keepView ? S && S.showIssues : true,
    viewingVersion: null,
  };
  setLeaveGuard(() => S && S.dirty);
  recompute();
  draw();
}

function recompute() {
  const r = S.res;
  S.dual = multiPlaced(S.data.assignments || {});
  if (!r.directory) {
    S.day = { date: S.date, weekday: r.weekday, weekend: !!r.weekend, people: r.people || [], rooms: r.rooms || [] };
    S.validation = null;
    return;
  }
  S.day = buildDay({ date: S.date, settings: S.settings, directory: r.directory, duties: r.duties, alloc: S.data });
  S.validation = validateDay(S.day, S.data, S.settings);
  S.people = new Map(S.day.people.map((p) => [p.staffId, p]));
}

const person = (id) => S.people && S.people.get(id);
const editable = () => !S.readOnly && !S.viewingVersion;

// -------------------------------------------------------------- mutations ---
function mutate(fn) {
  S.undo.push(JSON.stringify(S.data));
  if (S.undo.length > 100) S.undo.shift();
  S.redo = [];
  fn(S.data);
  S.dirty = true;
  recompute();
  draw();
}
function undo() {
  if (!S.undo.length) return;
  S.redo.push(JSON.stringify(S.data));
  S.data = JSON.parse(S.undo.pop());
  S.dirty = true;
  S.selected = null;
  recompute();
  draw();
}
function redo() {
  if (!S.redo.length) return;
  S.undo.push(JSON.stringify(S.data));
  S.data = JSON.parse(S.redo.pop());
  S.dirty = true;
  recompute();
  draw();
}

const nextOrder = (d) => Math.max(0, ...Object.values(d.assignments).map((a) => a.order || 0)) + 1;

/** capacity of a role in an area (Infinity for lists) */
function slotCount(area, role) {
  const room = S.day.rooms.find((r) => r.id === area);
  if (room) {
    if (room.kind === 'or') return role === 'tl' ? 1 : role === 'an' ? (room.needsAnaesthesia === false ? 0 : 1) : Math.max(roomCapacity(room) - 1, 0);
    if (room.kind === 'endo') return role === 'an' ? 1 : 2;
    if (room.kind === 'single') return room.places || 1;
    return Infinity;
  }
  const sp = SPECIAL_AREAS[area];
  if (sp && sp.kind === 'single') return 1;
  if (sp && sp.kind === 'shift' && (role === 'tl' || role === MOT_SHIFT_TL)) return 1;
  return Infinity;
}

/** Move a person into area/role (index = slot position for fixed slots). Swaps with an occupant. */
function placeInto(staffId, area, role, index = -1) {
  const p = person(staffId);
  if (!p) return;
  if (area === 'COMP' && p.code !== 'C' && p.code !== 'Q') {
    chooseCQ(staffId);
    return;
  }
  mutate((d) => {
    const A = d.assignments;
    const prev = A[staffId] ? { ...A[staffId] } : null;
    const cap = slotCount(area, role);
    let occupant = null;
    if (cap !== Infinity) {
      const members = areaMembers(A, area, role).filter((m) => m.staffId !== staffId);
      if (index >= 0 && index < cap) occupant = members[index] || null;
      else if (members.length >= cap) occupant = members[members.length - 1];
    }
    const order = occupant ? occupant.order : nextOrder(d);
    if (occupant && occupant.secondary) {
      // the place was someone's second place: they simply stop covering it
      dropSecond(A, occupant.staffId, area);
    } else if (occupant) {
      // swap: the occupant takes the mover's old place and keeps their own second places
      const theirs = (A[occupant.staffId].also || []).filter((x) => !prev || x.area !== prev.area);
      if (prev) {
        const { also: _mine, ...place } = prev;
        A[occupant.staffId] = { ...place, manual: true, ...(theirs.length ? { also: theirs } : {}) };
      } else delete A[occupant.staffId];
    }
    const also = prev && prev.also ? prev.also.filter((x) => x.area !== area) : [];
    A[staffId] = { area, role, manual: true, order, ...(also.length ? { also } : {}), ...(prev && prev.post && area === 'ORDERLY' ? { post: prev.post } : {}) };
    // status boxes register the matching duty for the day
    if (STATUS_CODE[area] && p.code !== STATUS_CODE[area]) {
      d.dutyOverrides[staffId] = { code: STATUS_CODE[area], reason: `Moved to ${SPECIAL_AREAS[area].name}` };
    }
    // leaving a status box restores the rostered duty when the status came from an override
    if (prev && ['SICK', 'COURSE', 'COMP'].includes(prev.area) && !['SICK', 'COURSE', 'COMP'].includes(area) && d.dutyOverrides[staffId]) {
      delete d.dutyOverrides[staffId];
    }
  });
  S.selected = null;
  draw();
}

function dropSecond(A, staffId, area) {
  const a = A[staffId];
  if (!a || !a.also) return;
  a.also = a.also.filter((x) => x.area !== area);
  if (!a.also.length) delete a.also;
}

/** Give a person a second place (one nurse covering two rooms). Manual only; highlighted on the sheet. */
function addSecondPlace(staffId, area, role) {
  const a = S.data.assignments[staffId];
  const p = person(staffId);
  if (!a) {
    toast(`${p ? p.displayName : staffId} has no place yet: place them first, then add a second place.`, 'error', 5000);
    return;
  }
  if (a.area === area) {
    toast('That is already their main place.', 'error');
    return;
  }
  if (['SICK', 'COURSE', 'COMP', 'EVENING', 'NIGHT', 'ORDERLY'].includes(area) || ['SICK', 'COURSE', 'COMP'].includes(a.area)) {
    toast('A second place can only be a working place on the same shift.', 'error', 5000);
    return;
  }
  let bumped = null;
  mutate((d) => {
    const A = d.assignments;
    const cap = slotCount(area, role);
    const members = areaMembers(A, area, role).filter((m) => m.staffId !== staffId);
    if (cap !== Infinity && members.length >= cap) {
      const out = members[members.length - 1];
      bumped = out.staffId;
      if (out.secondary) dropSecond(A, out.staffId, area);
      else delete A[out.staffId];
    }
    const me = A[staffId];
    me.also = [...(me.also || []).filter((x) => x.area !== area), { area, role, order: nextOrder(d) }];
    me.manual = true;
  });
  S.selected = null;
  S.secondMode = false;
  draw();
  toast(`${p ? p.displayName : staffId} now covers two places; the name is highlighted on the sheet.${bumped && person(bumped) ? ` ${person(bumped).displayName} left that place (now in Unallocated).` : ''}`, 'ok', 5000);
}

function unassign(staffId) {
  mutate((d) => {
    const prev = d.assignments[staffId];
    delete d.assignments[staffId];
    if (prev && ['SICK', 'COURSE', 'COMP'].includes(prev.area) && d.dutyOverrides[staffId]) delete d.dutyOverrides[staffId];
  });
  S.selected = null;
  draw();
}

function setDuty(staffId, code, reason) {
  mutate((d) => {
    const p = person(staffId);
    if (p && code === p.rosterCode) delete d.dutyOverrides[staffId];
    else d.dutyOverrides[staffId] = { code, reason: reason || '' };
    const target = { SL: 'SICK', R: 'COURSE', C: 'COMP', Q: 'COMP' }[code];
    const A = d.assignments;
    if (target) A[staffId] = { area: target, role: 'staff', manual: true, order: nextOrder(d) };
    else if (A[staffId] && (['SICK', 'COURSE', 'COMP'].includes(A[staffId].area) || ['L', 'ML', '/'].includes(code))) delete A[staffId];
    else if (A[staffId] && ['E', 'N', 'n'].includes(code) && !['EVENING', 'NIGHT'].includes(A[staffId].area)) {
      A[staffId] = { area: code === 'E' ? 'EVENING' : 'NIGHT', role: 'staff', manual: true, order: nextOrder(d) };
    }
  });
}

function chooseCQ(staffId) {
  const p = person(staffId);
  modal(`Compensated hours off — ${p.displayName}`, h('p', null, 'Register compensated hours off for this day as:'), {
    actions: [
      { label: 'Cancel' },
      { label: 'C', class: 'primary', onClick: () => setDuty(staffId, 'C', 'Assigned C/Q') },
      { label: 'Q', class: 'primary', onClick: () => setDuty(staffId, 'Q', 'Assigned C/Q') },
    ],
  });
}

// ---------------------------------------------------------------- drawing ---
function draw() {
  if (!S) return;
  const v = S.validation;
  clear(root,
    toolbar(),
    S.viewingVersion ? h('div', { class: 'banner info no-print' }, `Viewing saved version ${S.viewingVersion.version} (${S.viewingVersion.status}, ${S.viewingVersion.saved_by}, ${fmtTime(S.viewingVersion.saved_at)}) — read only. `,
      h('button', { class: 'link', onclick: () => load(S.date) }, 'Back to current'),
      can('restore_version') ? h('button', { class: 'link', onclick: restoreViewed }, 'Restore this version') : null) : null,
    coverageBanner(),
    S.res.published === false ? h('div', { class: 'panel' }, S.res.message) : [
      v ? summaryStrip(v.summary) : null,
      v ? issuesPanel(v) : null,
      h('div', { class: 'day-layout' },
        h('div', { class: 'sheet-wrap' }, sheet()),
        S.res.directory ? sidePanel() : null),
    ],
    S.res.published === false ? null : censusWindow(),
    selectionBar());
  requestAnimationFrame(() => fitNames());
}
// names are measured again once the web font has loaded (it is wider than the fallback)
if (document.fonts) {
  document.fonts.ready.then(() => fitNames());
  document.fonts.addEventListener('loadingdone', () => fitNames());
}

// ---------------------------------------------------------------- fitting names ---
// A name that is wider than its cell is drawn smaller (down to a readable minimum)
// instead of being cut, so columns keep their size. Done for the screen after each
// draw, and for the A4 print just before printing (measured at the print width).
const FIT_MIN = { screen: 8.5, print: 7 };
function fitNames(mode = 'screen') {
  const sheetEl = document.getElementById('sheet');
  if (!sheetEl) return;
  const prop = mode === 'print' ? '--fp' : '--fs';
  const els = [...sheetEl.querySelectorAll('.chip, .t th small')];
  for (const el of els) { el.style.removeProperty(prop); el.classList.remove(`tight-${mode}`, `tightest-${mode}`); }
  // the text that may be cut: the name inside a chip, or the header line itself
  const textOf = (el) => (el.classList.contains('chip') ? el.querySelector('.nm') || el : el);
  // exact (sub-pixel) widths: scrollWidth is rounded and misses names cut by a fraction of a pixel
  const range = document.createRange();
  const need = (t) => { range.selectNodeContents(t); return range.getBoundingClientRect().width; };
  const room = (t) => t.getBoundingClientRect().width - (parseFloat(getComputedStyle(t).paddingLeft) || 0) - (parseFloat(getComputedStyle(t).paddingRight) || 0);
  const cut = (el) => { const t = textOf(el); const w = room(t); return w > 0 && need(t) > w + 0.05; };
  // measure everything first; then a compact chip (less padding, smaller duty code) and,
  // only if still needed, a smaller font
  const over = els.filter(cut).map((el) => [el, parseFloat(getComputedStyle(el).fontSize) || 11]);
  for (const [el, base] of over) {
    el.style.setProperty(prop, `${base}px`);
    el.classList.add(`tight-${mode}`);
    if (!cut(el)) continue;
    const t = textOf(el);
    let f = Math.max(FIT_MIN[mode], Math.floor(base * (room(t) / need(t)) * 4) / 4);
    el.style.setProperty(prop, `${f}px`);
    while (cut(el) && f > FIT_MIN[mode]) {
      f -= 0.25;
      el.style.setProperty(prop, `${f}px`);
    }
    // last step: the duty code becomes a small superscript and the senior dot goes (the name stays bold)
    if (cut(el)) el.classList.add(`tightest-${mode}`);
  }
}
const PRINT_PAGE = { width: 1069, height: 735 }; // A4 landscape less 7 mm margins, in CSS px
function fitForPrint() {
  // lay the sheet out as on the A4 page for a moment, measure, and keep the sizes for print
  const sheetEl = document.getElementById('sheet');
  if (!sheetEl) return;
  document.body.classList.add('print-fit');
  try {
    fitNames('print');
    // one page: scale the whole sheet down when a busy day is taller than the page
    const zoom = Math.max(0.6, Math.min(0.86, PRINT_PAGE.width / sheetEl.offsetWidth, (PRINT_PAGE.height - 4) / sheetEl.offsetHeight));
    sheetEl.style.setProperty('--print-zoom', zoom.toFixed(3));
  } finally { document.body.classList.remove('print-fit'); }
}
let fitTimer = null;
window.addEventListener('resize', () => { clearTimeout(fitTimer); fitTimer = setTimeout(() => fitNames(), 120); });
window.addEventListener('beforeprint', fitForPrint);

function switchLayout() {
  const toWeekend = !S.day.weekend;
  const msg = toWeekend
    ? 'Switch this day to the weekend / holiday layout? Room places are cleared; Generate lists everyone on duty by shift with a team leader.'
    : 'Switch this day to the weekday layout with rooms? The weekend list is cleared; Generate distributes staff to rooms.';
  confirmDialog(toWeekend ? 'Weekend / holiday layout' : 'Weekday layout', msg, { okLabel: 'Switch' }).then((ok) => ok && mutate((d) => {
    const weekendByDefault = (S.settings.weekendDays ?? [5, 6]).includes(S.day.weekday);
    if (toWeekend === weekendByDefault) delete d.layout;
    else d.layout = toWeekend ? 'weekend' : 'weekday';
    // places that do not exist in the new layout go back to the unallocated list
    const rooms = new Set(S.settings.rooms.map((r) => r.id));
    for (const [id, a] of Object.entries(d.assignments)) {
      if (toWeekend ? rooms.has(a.area) : a.area === 'MORNING') delete d.assignments[id];
    }
  }));
}

function coverageBanner() {
  const periods = S.res.periods || state.periods || [];
  if (!S.res.directory) return null;
  const covered = periods.some((p) => p.start <= S.date && p.end >= S.date);
  if (covered) return null;
  return h('div', { class: 'banner warn no-print' }, `No confirmed roster covers ${fmtDate(S.date)}. `, can('upload_roster') ? h('a', { href: '#/rosters' }, 'Upload a roster') : 'Ask a team leader to upload the roster.');
}

function toolbar() {
  const dateInput = h('input', { type: 'date', value: S.date, 'aria-label': 'Allocation date', onchange: (e) => e.target.value && go(`#/day/${e.target.value}`) });
  const periods = (S.res.periods || state.periods || []);
  if (periods.length) {
    dateInput.min = periods.reduce((m, p) => (p.start < m ? p.start : m), periods[0].start);
    dateInput.max = periods.reduce((m, p) => (p.end > m ? p.end : m), periods[0].end);
  }
  const statusBadge = S.status === 'final' ? h('span', { class: 'badge ok' }, 'Published') : S.status === 'draft' ? h('span', { class: 'badge draft' }, 'Draft') : h('span', { class: 'badge muted' }, 'Not started');
  const ed = editable();
  return h('div', { class: 'toolbar no-print' },
    h('div', { class: 'group' },
      h('button', { class: 'icon', title: 'Previous day', 'aria-label': 'Previous day', onclick: () => go(`#/day/${addDays(S.date, -1)}`) }, '‹'),
      dateInput,
      h('button', { class: 'icon', title: 'Next day', 'aria-label': 'Next day', onclick: () => go(`#/day/${addDays(S.date, 1)}`) }, '›'),
      S.date === state.tomorrow ? h('span', { class: 'hint' }, 'Tomorrow') : h('button', { class: 'link', onclick: () => go(`#/day/${state.tomorrow}`) }, 'Tomorrow'),
    ),
    h('div', { class: 'group status' }, statusBadge,
      S.version ? h('span', { class: 'hint', title: S.res.updatedAt ? fmtTime(S.res.updatedAt) : '' }, `v${S.version} · ${S.res.updatedBy || ''}`) : null,
      S.dirty ? h('span', { class: 'badge unsaved' }, 'Unsaved changes') : null,
      S.readOnly && S.res.directory ? h('span', { class: 'hint' }, 'Read only') : null,
      ed && S.res.directory ? h('button', { class: 'link', onclick: switchLayout, title: 'Weekend / holiday layout lists who is on duty and who leads each shift, without rooms' }, S.day.weekend ? 'Use weekday layout (rooms)' : 'Use weekend / holiday layout') : null),
    h('div', { class: 'group actions' },
      ed ? h('button', { class: 'primary', onclick: generate, title: 'Allocate staff automatically using the rules' }, 'Generate allocation') : null,
      ed ? h('button', { onclick: undo, disabled: !S.undo.length, title: 'Undo (Ctrl+Z)' }, 'Undo') : null,
      ed ? h('button', { onclick: redo, disabled: !S.redo.length, title: 'Redo (Ctrl+Y)' }, 'Redo') : null,
      ed ? h('button', { onclick: () => save('draft'), disabled: !S.dirty }, 'Save draft') : null,
      ed && can('publish') ? h('button', { class: 'publish', onclick: publishDialog }, S.status === 'final' && !S.dirty ? 'Published ✓' : 'Finalize & publish') : null,
      ed && S.status === 'final' && !S.dirty ? h('button', { class: 'link', onclick: () => save('unpublish') }, 'Unpublish') : null,
      h('button', { onclick: () => { fitForPrint(); window.print(); } }, 'Print / PDF'),
      h('button', { onclick: exportXlsx }, 'Excel'),
      h('button', { class: censusOpen() ? 'on' : '', 'aria-pressed': String(censusOpen()), onclick: toggleCensus, title: 'Show or hide the staffing census window' }, 'Census'),
      can('view_drafts') ? h('button', { onclick: showHistory }, 'History') : null,
      can('view_drafts') ? h('button', { onclick: showChangeLog, title: 'Who changed what on this day' }, 'Change log') : null,
    ));
}

function summaryStrip(s) {
  const pill = (label, value, cls = '') => h('div', { class: `pill ${cls}` }, h('b', null, value), h('span', null, label));
  return h('div', { class: 'summary no-print', 'aria-label': 'Daily summary' },
    pill('Available', s.available), pill('Allocated', s.allocated, 'ok'), pill('Unallocated', s.unallocated, s.unallocated ? 'warn' : ''),
    h('div', { class: 'sep' }),
    ...['D', 'd', 'E', 'N', 'n'].map((c) => pill(c, s.codes[c], `code-${c === c.toLowerCase() ? `l${c}` : c}`)),
    h('div', { class: 'sep' }),
    pill('Anaesthesia', s.anaesthesia), pill('Recovery', s.recovery), pill('MOT', s.mot), pill('Orderlies', s.orderlies),
    h('div', { class: 'sep' }),
    pill('Sick', s.sick, s.sick ? 'sick' : ''), pill('Course', s.course), pill('C/Q', s.comp),
    h('div', { class: 'sep' }),
    pill('Active rooms', s.activeRooms), pill('Rooms short', s.roomsWithShortage, s.roomsWithShortage ? 'warn' : ''));
}

function issuesPanel(v) {
  const crit = v.issues.filter((i) => i.severity === 'critical');
  const short = v.issues.filter((i) => i.severity === 'shortage');
  const warn = v.issues.filter((i) => i.severity === 'warning');
  if (!v.issues.length) return h('div', { class: 'issues ok no-print' }, '✓ No conflicts, shortages or warnings.');
  const acks = S.data.acknowledgements || {};
  return h('details', { class: 'issues no-print', open: S.showIssues, ontoggle: (e) => { S.showIssues = e.target.open; } },
    h('summary', null,
      crit.length ? h('span', { class: 'badge critical' }, `${crit.length} conflict${crit.length > 1 ? 's' : ''} (blocks publishing)`) : null,
      short.length ? h('span', { class: 'badge shortage' }, `${short.length} to acknowledge`) : null,
      warn.length ? h('span', { class: 'badge warning' }, `${warn.length} warning${warn.length > 1 ? 's' : ''}`) : null),
    h('ul', null, v.issues.map((i) => h('li', {
      class: `issue ${i.severity}`,
      onclick: () => flash(i),
      title: 'Show where',
    }, h('span', { class: 'sev' }, i.severity === 'critical' ? 'Conflict' : i.severity === 'shortage' ? (acks[i.key] ? 'Acknowledged' : 'Shortage') : 'Warning'), i.message))));
}

function flash(issue) {
  const sel = [];
  for (const id of issue.staffIds || []) sel.push(`[data-staff="${CSS.escape(id)}"]`);
  for (const a of [issue.area, ...(issue.areas || [])].filter(Boolean)) sel.push(`th[data-area="${CSS.escape(a)}"], td[data-area="${CSS.escape(a)}"]`);
  if (!sel.length) return;
  const els = root.querySelectorAll(sel.join(','));
  els.forEach((e) => {
    e.classList.remove('flash');
    void e.offsetWidth;
    e.classList.add('flash');
  });
  if (els[0]) els[0].scrollIntoView({ block: 'center', behavior: 'smooth' });
}

// ---------------------------------------------------------------- chips ---
function specColor(spec) {
  if (!spec) return '#94a3b8';
  let x = 0;
  for (const c of specKey(spec)) x = (x * 31 + c.charCodeAt(0)) >>> 0;
  return SPEC_COLORS[x % SPEC_COLORS.length];
}

function carmBadge(r) {
  return r.active && r.carm ? h('span', { class: 'carm', title: 'C-arm (X-ray) priority today' }, 'C-arm') : null;
}

function chip(id, a) {
  const p = person(id) || (S.res.people || []).find((x) => x.staffId === id);
  if (!p) return h('span', { class: 'chip missing', title: id }, id);
  const code = p.code || '';
  const cls = ['chip', `code-${code && code === code.toLowerCase() && /[a-z]/.test(code) ? `l${code}` : code.replace('/', 'off')}`];
  if (a && a.manual) cls.push('manual');
  const dual = S.dual && S.dual.get(id);
  if (dual) cls.push('dual');
  if (a && a.secondary) cls.push('second');
  if (S.selected === id) cls.push('selected');
  if (p.senior) cls.push('senior');
  const title = [`${p.fullName} · ID ${id}`, p.specialty || CATS[p.category] || '', `Duty ${code || '—'}${p.overridden ? ` (roster: ${p.rosterCode || 'none'}${p.overrideReason ? `; ${p.overrideReason}` : ''})` : ''}`, p.senior ? 'Senior' : 'Junior', a && a.manual ? 'Manually placed' : a ? 'Placed automatically' : '', dual ? `Covers ${dual.length} places: ${dual.map(areaLabel).join(' and ')}` : '', a && a.shift ? '12-hour day: also leads the evening shift' : '', p.orientee ? '* In orientation (new to OT)' : ''].filter(Boolean).join('\n');
  const el = h('span', {
    class: cls.join(' '), title, dataset: { staff: id }, draggable: editable() && !(a && a.secondary) ? 'true' : null, tabindex: editable() ? '0' : null,
    style: { borderLeftColor: p.category === 'ot_nurse' ? specColor(p.specialty) : undefined },
    onclick: (e) => { e.stopPropagation(); if (a && a.secondary && !S.selected) secondPlaceDialog(id, a.area); else onChipClick(id); },
    onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onChipClick(id); } },
    ondragstart: (e) => { e.dataTransfer.setData('text/plain', id); e.dataTransfer.effectAllowed = 'copyMove'; },
  }, h('span', { class: 'nm' }, p.displayName), p.orientee ? h('span', { class: 'ori', 'aria-label': 'in orientation' }, '*') : null,
  code && code !== 'D' ? h('small', { class: 'code' }, code) : null,
  a && a.post ? h('small', { class: 'post' }, `→ ${a.post}`) : null);
  return el;
}

function onChipClick(id) {
  if (!editable()) {
    showPerson(id);
    return;
  }
  if (S.selected && S.selected !== id) {
    if (S.secondMode) {
      const t = S.data.assignments[id];
      if (t) addSecondPlace(S.selected, t.area, t.role);
      return;
    }
    // swap with the clicked person's place
    const target = S.data.assignments[id];
    if (target) {
      const idx = areaMembers(S.data.assignments, target.area, target.role).findIndex((m) => m.staffId === id);
      placeInto(S.selected, target.area, target.role, idx);
      return;
    }
  }
  if (S.selected === id) {
    showPerson(id);
    return;
  }
  S.selected = id;
  draw();
}

function dropTarget(el, area, role, index = -1) {
  if (!editable()) return el;
  el.dataset.area = area;
  el.classList.add('drop');
  el.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = e.ctrlKey || e.altKey || e.metaKey ? 'copy' : 'move'; el.classList.add('over'); });
  el.addEventListener('dragleave', () => el.classList.remove('over'));
  el.addEventListener('drop', (e) => {
    e.preventDefault();
    el.classList.remove('over');
    const id = e.dataTransfer.getData('text/plain');
    if (!id) return;
    // Ctrl / Alt / Cmd while dropping: keep the current place and add this one as a second place
    if (e.ctrlKey || e.altKey || e.metaKey) addSecondPlace(id, area, role);
    else placeInto(id, area, role, index);
  });
  el.addEventListener('click', () => {
    if (!S.selected) return;
    if (S.secondMode) addSecondPlace(S.selected, area, role);
    else placeInto(S.selected, area, role, index);
  });
  return el;
}

/** one fixed slot (TL, Nurse 1, …) */
function slotCell(area, role, index, extraClass = '') {
  const members = areaMembers(S.data.assignments, area, role);
  const m = members[index];
  const td = h('td', { class: `slot ${extraClass}`, dataset: { area } }, m ? chip(m.staffId, m) : null);
  // more people than slots (only possible through bad data): show them so nothing disappears
  if (index === slotCount(area, role) - 1 && members.length > index + 1) members.slice(index + 1).forEach((x) => td.append(chip(x.staffId, x)));
  return dropTarget(td, area, role, index);
}

/** a list area (recovery, reception, status boxes …) */
function listCell(area, role = 'staff', filter = null, attrs = {}) {
  const members = areaMembers(S.data.assignments, area, role).filter((m) => !filter || (person(m.staffId) && filter(person(m.staffId))));
  const td = h('td', { class: 'slot list', ...attrs, dataset: { area } }, members.map((m) => chip(m.staffId, m)));
  return dropTarget(td, area, role, -1);
}

// ---------------------------------------------------------------- sheet ---
function sheet() {
  const rooms = S.day.rooms;
  const byId = (id) => rooms.find((r) => r.id === id);
  const ors = rooms.filter((r) => r.section === 'main_ot' && r.kind === 'or');
  const ssn = rooms.find((r) => r.section === 'main_ot' && r.kind === 'list');
  const wd = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][S.day.weekday];
  const [y, m, d] = S.date.split('-');
  // staffing census: a small summary sits in the corner of each shift section
  const cz = census(S.day, S.data, S.settings || {});

  const header = h('div', { class: 'sheet-head' },
    h('div', { class: 'title' },
      h('img', { src: 'assets/logo.png', alt: 'University Medical City logo' }),
      h('div', null,
        h('div', { class: 'org umc' }, 'University Medical City'),
        h('div', { class: 'org' }, 'Sultan Qaboos University Hospital'),
        h('h1', null, 'Operating Theater Daily Assignment', (S.status !== 'final' || S.dirty) && S.res.directory ? h('span', { class: 'draft-mark' }, ' — DRAFT') : null),
        h('div', { class: 'fields' },
          field('Date', `${d}/${m}/${y}`), field('Day', wd),
          fieldSlot('HN', 'HN'), fieldSlot('DHN', 'DHN'), fieldSlot('Clerk', 'CLERK')))),
    h('table', { class: 't recept', style: themeVars('main') }, h('tbody', null,
      [['Main Reception', 'REC_MAIN'], ['2nd Floor Reception', 'REC_2F'], ['3rd Floor Reception', 'REC_3F']].map(([label, area]) => h('tr', null, h('td', { class: 'l' }, label), listCell(area))))));

  const orHead = h('tr', null, h('th', { class: 'hd' }, 'Main OT', corner(cz.ot, 'morning', 'Morning on duty — Main OT & Anaesthesia')),
    ors.map((r) => h('th', {
      class: `${r.id === 'EMERGENCY' ? 'em' : ''} ${r.active ? '' : 'closed'}${r.active && r.noStaff ? ' nostaff' : ''} roomhead`, dataset: { area: r.id },
      title: [r.name, r.active && r.noStaff ? 'Used by an outside team with its own staff: no OT staff needed' : null, r.active ? [r.team && `Team: ${r.team}`, r.specialty && `Specialty: ${r.specialty}`, r.anySpecialty && !r.specialty ? 'Any specialty' : null].filter(Boolean).join(' · ') : r.inactiveReason, editable() ? '(click for today\'s room settings)' : ''].filter(Boolean).join('\n'), onclick: editable() ? () => roomDialog(r.id) : null,
    }, r.name, carmBadge(r), h('small', null, !r.active ? 'closed' : r.noStaff ? `${r.team || 'outside team'} · own staff`
      : [r.team, r.specialty && specKey(r.specialty) !== specKey(r.team) ? r.specialty : null].filter(Boolean).join(' · ') || (r.anySpecialty ? 'any' : '—')))),
    ssn ? h('th', { class: 'ssn' }, ssn.name) : null);
  const orRows = [['TL', 'tl', 0], ['Nurse 1', 'nurse', 0], ['Nurse 2', 'nurse', 1], ['A.N', 'an', 0]].map(([label, role, idx], i) => h('tr', null,
    h('td', { class: 'l' }, label),
    ors.map((r) => {
      if (r.active && r.noStaff && !areaMembers(S.data.assignments, r.id).length) {
        // an outside team brings its own staff: one greyed cell over the four rows
        return i === 0 ? h('td', { class: 'x nostaff', rowspan: 4, dataset: { area: r.id } }, h('span', { class: 'no-list' }, 'no OT staff needed')) : null;
      }
      return r.active || areaMembers(S.data.assignments, r.id, role).length
        ? slotCell(r.id, role, idx, `${r.id === 'EMERGENCY' ? 'e' : ''}${slotCount(r.id, role) <= idx ? ' disabled' : ''}`)
        : h('td', { class: 'x closed', dataset: { area: r.id } });
    }),
    i === 0 && ssn ? listCell(ssn.id, 'staff', null, { rowspan: 4 }) : null));
  const mainOt = h('table', { class: 't main-ot', style: themeVars('main') }, h('thead', null, orHead), h('tbody', null, orRows));

  const recs = rooms.filter((r) => r.section === 'recovery');
  const recovery = h('table', { class: 't', style: themeVars('rr') },
    h('thead', null, h('tr', null, h('th', { class: 'hd', colspan: 2 }, 'Recovery Room'))),
    h('tbody', null, recs.map((r) => {
      const n = areaMembers(S.data.assignments, r.id).length;
      return h('tr', null, h('td', { class: 'l' }, r.name, r.minStaff ? h('small', { class: `${n < r.minStaff ? 'short' : 'okc'} no-print` }, ` ${n}/${r.minStaff}`) : null), r.active ? listCell(r.id) : h('td', { class: 'x' }, 'closed'));
    })));

  const endos = rooms.filter((r) => r.kind === 'endo');
  const mot = h('table', { class: 't', style: themeVars('mot') },
    h('thead', null, h('tr', null, h('th', { class: 'hd' }, 'MOT', corner(cz.mot, 'morning', 'Morning on duty — Minor OT')), endos.map((e) => h('th', {
      class: `${e.active ? '' : 'closed'} roomhead`, dataset: { area: e.id }, title: e.active ? e.team || '' : e.inactiveReason, onclick: editable() ? () => roomDialog(e.id) : null,
    }, e.name, carmBadge(e), e.team || !e.active ? h('small', null, e.active ? e.team : 'closed') : null)))),
    h('tbody', null,
      byId('MOT_TL') ? h('tr', null, h('td', { class: 'l' }, 'MOT TL'), withColspan(slotCell('MOT_TL', 'staff', 0, 'x'), endos.length)) : null,
      [['Nurse 1', 'nurse', 0], ['Nurse 2', 'nurse', 1], ['A.N', 'an', 0]].map(([label, role, idx]) => h('tr', null, h('td', { class: 'l' }, label), endos.map((e) => slotCell(e.id, role, idx)))),
      byId('MOT_RR') ? h('tr', null, h('td', { class: 'l' }, 'MOT RR'), withColspan(listCell('MOT_RR'), endos.length)) : null));

  const dot = byId('DOT') ? h('table', { class: 't', style: themeVars('dot') },
    h('thead', null, h('tr', null, h('th', { class: 'hd', colspan: 2 }, 'DOT'))),
    h('tbody', null,
      [['DOT TL', 'tl', 0], ['Nurse 1', 'nurse', 0], ['Nurse 2', 'nurse', 1], ['A.N', 'an', 0]].map(([label, role, idx]) => h('tr', null, h('td', { class: 'l' }, label), slotCell('DOT', role, idx, role === 'tl' ? 'x' : ''))),
      byId('DOT_RR') ? h('tr', null, h('td', { class: 'l' }, 'DOT RR'), listCell('DOT_RR')) : null)) : null;
  const specials = rooms.filter((r) => r.section === 'special');
  const special = specials.length ? h('table', { class: 't', style: themeVars('special') },
    h('thead', null, h('tr', null, h('th', { class: 'hd', colspan: 2 }, 'MRI / Cath Lab / IR'))),
    h('tbody', null, specials.map((r) => {
      const members = areaMembers(S.data.assignments, r.id);
      const cell = !r.active && !members.length ? h('td', { class: 'x closed', dataset: { area: r.id }, title: r.inactiveReason || '' }, h('span', { class: 'no-list' }, 'no list'))
        : (r.places || 1) > 1 ? listCell(r.id) : slotCell(r.id, 'staff', 0);
      return h('tr', null, h('td', {
        class: `l${editable() ? ' roomhead' : ''}`, onclick: editable() ? () => roomDialog(r.id) : null, title: editable() ? 'Click for today\'s settings' : '',
      }, r.name, r.active && r.team ? h('small', { class: 'list-name' }, ` ${r.team}`) : null, (r.places || 1) > 1 ? h('small', { class: 'list-name' }, ` ×${r.places}`) : null), cell);
    }))) : null;

  const statusCols = [['9–5', 'NINE5'], ['Courses', 'COURSE'], ['Others', 'OTHER'], ['Sick / Emergency Leave', 'SICK'], ['C/Q', 'COMP']];
  // Main OT, anaesthesia and minor OT are separate units of the OT department: listed apart
  const isAna = (p) => p.category === 'anaesthesia';
  const isMot = (p) => p.category === 'mot';
  const motInStatus = statusCols.some(([, a]) => areaMembers(S.data.assignments, a).some((m) => person(m.staffId) && isMot(person(m.staffId))));
  const status = h('table', { class: 't status', style: themeVars('status') },
    h('thead', null, h('tr', null, h('th', { class: 'hd' }, 'Staff Status'), statusCols.map(([t, a]) => h('th', { class: a === 'SICK' ? 'sk' : '', dataset: { area: a } }, t)))),
    h('tbody', null, [['OR', (p) => !isAna(p) && !(motInStatus && isMot(p))], motInStatus ? ['MOT', isMot] : null, ['ANA', isAna]].filter(Boolean).map(([label, f]) => h('tr', null, h('td', { class: 'l' }, label), statusCols.map(([, a]) => listCell(a, 'staff', f, { class: `slot list${a === 'SICK' ? ' sk' : ''}` }))))));

  const shift = (title, area, theme, part) => {
    // minor OT is led apart: when its staff work in this shift they get their own row and team leader
    const mot = areaMembers(S.data.assignments, area).some((m) => person(m.staffId) && isMot(person(m.staffId)));
    const rows = [['OR', (p) => !isAna(p) && !isMot(p)], ['ANA / RR', isAna]];
    const name = { morning: 'Morning', evening: 'Evening', night: 'Night' }[part];
    return h('table', { class: 't shift', style: themeVars(theme) },
      h('thead', null, h('tr', null, h('th', { class: 'hd' }, title), h('th', { class: 'tlh' }, 'Team Leader'),
        h('th', { class: 'has-cz' }, 'Staff on Duty', corner(cz.ot, part, `${name} on duty — Main OT & Anaesthesia`, 'r', mot ? [cz.mot, 'Minor OT'] : null)))),
      h('tbody', null,
        rows.map(([label, f], i) => h('tr', null, h('td', { class: 'l' }, label),
          i === 0 ? withRowspan(slotCell(area, 'tl', 0, 'x'), rows.length) : null, listCell(area, 'staff', f))),
        mot ? h('tr', { class: 'mot-row' }, h('td', { class: 'l' }, 'MOT'), slotCell(area, MOT_SHIFT_TL, 0, 'x'), listCell(area, 'staff', isMot)) : null));
  };
  const foot = h('div', { class: 'sheet-foot' }, h('span', null, 'SQUH-NUR (THS)-Dailyassignemet-04'),
    S.dirty ? h('span', null, 'Unsaved changes — not the published version')
      : S.status === 'final' && S.res.publishedBy ? h('span', null, `Published by ${S.res.publishedBy} · ${fmtTime(S.res.publishedAt)}`) : h('span', null, S.res.directory ? 'Draft — not published' : ''));

  if (S.day.weekend) {
    // weekend / holiday: no rooms or specialties, only who is on duty and who leads each shift
    const anyIn = (area) => areaMembers(S.data.assignments, area).length > 0;
    const recept = ['REC_MAIN', 'REC_2F', 'REC_3F'].some(anyIn) ? header.lastChild : null;
    if (!recept) header.lastChild.remove();
    return h('div', { class: 'sheet weekend', id: 'sheet' },
      header,
      h('div', { class: 'weekend-note' }, 'Weekend / holiday layout — no room distribution'),
      shift('Morning Shift', 'MORNING', 'main', 'morning'),
      shift('Evening Shift', 'EVENING', 'evening', 'evening'),
      shift('Night Shift', 'NIGHT', 'night', 'night'),
      status,
      orderlyBox(),
      foot);
  }

  return h('div', { class: 'sheet', id: 'sheet' },
    header, mainOt,
    h('div', { class: 'row' },
      h('div', { class: 'col-main' }, recovery, mot),
      h('div', { class: 'col-side' }, dot, special)),
    status,
    shift('Evening Shift', 'EVENING', 'evening', 'evening'),
    shift('Night Shift', 'NIGHT', 'night', 'night'),
    orderlyBox(),
    foot);
}

// ---------------------------------------------------------------- census ---
const CZ_LABEL = { morningTl: 'TL', morningSn: 'SN (D)', morning12: '12 hr (d)', eveningTl: 'TL', eveningSn: 'SN (E)', nightTl: 'TL', nightSn: 'SN (N)', night12: '12 hr (n)' };
const namesOf = (ids) => ids.map((id) => (person(id) ? person(id).displayName : id)).join(', ');

/** small summary in the corner of a section: "TL 1 · SN 6"; the names show on hover */
function corner(c, part, title, side = '', extra = null) {
  const lines = (x) => shiftSummaryIds(x, part).map(([k, ids]) => `${CZ_LABEL[k]} ${ids.length}${ids.length ? `: ${namesOf(ids)}` : ''}`);
  const tip = [title, ...lines(c), ...(extra ? [`— ${extra[1]}`, ...lines(extra[0])] : []), '(Sick, C/Q and courses not counted)'].join('\n');
  return h('small', { class: `cz ${side}`, title: tip }, shiftSummary(c, part), extra ? ` | MOT ${shiftSummary(extra[0], part)}` : '');
}

const CENSUS_KEY = 'ot.census';
function censusPrefs() {
  try { return JSON.parse(localStorage.getItem(CENSUS_KEY)) || {}; } catch { return {}; }
}
function setCensusPrefs(patch) {
  try { localStorage.setItem(CENSUS_KEY, JSON.stringify({ ...censusPrefs(), ...patch })); } catch { /* private mode */ }
}
const censusOpen = () => !!censusPrefs().open;
function toggleCensus() {
  setCensusPrefs({ open: !censusOpen() });
  draw();
}

/** the staffing census in its own window, shown or hidden with the Census button */
function censusWindow() {
  if (!censusOpen() || !S.day) return null;
  const prefs = censusPrefs();
  const cz = census(S.day, S.data, S.settings || {});
  const shows = Object.fromEntries(CENSUS_UNITS.map(([u, , cols]) => [u, new Set(cols.map(([, , k]) => k))]));
  const cell = (u, k) => {
    if (!shows[u].has(k)) return h('td', { class: 'na' }, '–');
    const { count, ids } = cz[u][k];
    return h('td', { class: `n${k === 'total' ? ' tot' : ''}`, title: namesOf(ids) },
      String(count), prefs.names && ids.length && k !== 'total' ? h('div', { class: 'who' }, namesOf(ids)) : null);
  };
  const body = [];
  let group = null;
  for (const [g, label, k] of CENSUS_COLUMNS) {
    if (g && g !== group) body.push(h('tr', { class: 'grp' }, h('th', { colSpan: 3 }, g)));
    group = g;
    body.push(h('tr', { class: k === 'total' ? 'tot' : '' }, h('td', { class: 'l' }, label), CENSUS_UNITS.map(([u]) => cell(u, k))));
  }
  const win = h('div', { class: 'census-win no-print', role: 'dialog', 'aria-label': 'Staffing census' },
    h('div', { class: 'cw-head' },
      h('strong', null, 'Staffing census'), h('span', { class: 'hint' }, fmtDate(S.date)),
      h('button', { class: 'icon', title: 'Hide the census', 'aria-label': 'Hide the census', onclick: toggleCensus }, '×')),
    h('div', { class: 'cw-body' },
      h('table', { class: 'cw' },
        h('thead', null, h('tr', null, h('th', null, ''), CENSUS_UNITS.map(([, title]) => h('th', null, title)))),
        h('tbody', null, body)),
      h('label', { class: 'cw-opt' }, h('input', { type: 'checkbox', checked: !!prefs.names, onchange: (e) => { setCensusPrefs({ names: e.target.checked }); draw(); } }), ' Show names'),
      h('p', { class: 'hint' }, 'Sick / Emergency Leave, C/Q and Courses are not counted. * = in orientation.')));
  if (prefs.x !== undefined) Object.assign(win.style, { left: `${Math.max(0, Math.min(prefs.x, innerWidth - 120))}px`, top: `${Math.max(0, Math.min(prefs.y, innerHeight - 60))}px`, right: 'auto', bottom: 'auto' });
  // the window can be moved by its title bar; the place is remembered
  const head = win.firstChild;
  head.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    const r = win.getBoundingClientRect();
    const dx = e.clientX - r.left, dy = e.clientY - r.top;
    head.setPointerCapture(e.pointerId);
    const move = (ev) => Object.assign(win.style, { left: `${ev.clientX - dx}px`, top: `${ev.clientY - dy}px`, right: 'auto', bottom: 'auto' });
    const up = () => {
      head.removeEventListener('pointermove', move);
      head.removeEventListener('pointerup', up);
      const b = win.getBoundingClientRect();
      setCensusPrefs({ x: Math.round(b.left), y: Math.round(b.top) });
    };
    head.addEventListener('pointermove', move);
    head.addEventListener('pointerup', up);
  });
  return win;
}

const THEMES = {
  main: ['#1f3a5f', '#0f2440', '#e6ecf3'], rr: ['#4b3b8f', '#33286b', '#ecebf7'], mot: ['#0f5f5c', '#0a3f3d', '#e3f1f0'],
  dot: ['#2f6b2f', '#1f4a1f', '#e8f2e6'], special: ['#7a2f5c', '#561f40', '#f6e9f1'], status: ['#475569', '#273244', '#eceff3'],
  evening: ['#b45309', '#7c3a05', '#fbefe3'], night: ['#312e81', '#1e1b4b', '#eceaf8'], orderly: ['#3f5f2a', '#2c4320', '#eef3e8'],
};
function themeVars(name) {
  const [c, d, l] = THEMES[name];
  return { '--c': c, '--d': d, '--l': l };
}
function withColspan(td, n) { td.colSpan = n; return td; }
function withRowspan(td, n) { td.rowSpan = n; return td; }
function field(label, value) {
  return h('span', { class: 'f' }, label, h('i', null, value));
}
function fieldSlot(label, area) {
  const members = areaMembers(S.data.assignments, area);
  const i = h('i', { class: 'slot', dataset: { area } }, members.map((m) => chip(m.staffId, m)));
  dropTarget(i, area, 'staff', 0);
  return h('span', { class: 'f' }, label, i);
}

function orderlyBox() {
  const members = areaMembers(S.data.assignments, 'ORDERLY');
  const posts = (S.settings && S.settings.orderlyPosts) || [];
  if (!members.length && !(S.day.people || []).some((p) => p.category === 'orderly' && p.available)) return null;
  // one row per duty code; orderlies who work in minor OT get rows of their own
  const settings = S.settings || {};
  const byCode = {};
  for (const m of members) {
    const p = person(m.staffId);
    const u = p ? orderlyUnit(p, settings) : 'ot';
    const c = `${u === 'mot' ? 'M' : ''}${p ? p.code : '?'}`;
    (byCode[c] = byCode[c] || []).push(m);
  }
  const rank = (k) => (k.startsWith('M') ? 10 : 0) + 'DdENn'.indexOf(k.replace(/^M/, ''));
  // census in the corner, by duty code like the other sections (minor OT apart)
  const cz = census(S.day, S.data, settings);
  const lines = (c) => ORDERLY_CODES.filter(([, k]) => c[k].count).map(([code, k]) => `${code} ${c[k].count}: ${namesOf(c[k].ids)}`);
  const tip = ['Medical orderlies on duty — Main OT', ...lines(cz.ot), ...(cz.mot.orderlies.count ? ['— Minor OT', ...lines(cz.mot)] : [])].join('\n');
  const summary = `${orderlySummary(cz.ot)}${cz.mot.orderlies.count ? ` | MOT ${orderlySummary(cz.mot, '')}` : ''}`;
  return h('table', { class: 't orderly', style: themeVars('orderly') },
    h('thead', null, h('tr', null, h('th', { class: 'hd' }, 'Medical Orderlies'), h('th', { class: 'has-cz' }, 'Staff on Duty', h('small', { class: 'cz r', title: tip }, summary)))),
    h('tbody', null, Object.keys(byCode).sort((a, b) => rank(a) - rank(b)).map((key) => {
      const code = key.startsWith('M') ? `${key.slice(1)} · MOT` : key;
      const td = h('td', { class: 'slot list', dataset: { area: 'ORDERLY' } }, byCode[key].map((m) => h('span', { class: 'orderly-item' }, chip(m.staffId, m),
        editable() && posts.length ? select([['', 'post…'], ...posts], m.post || '', { class: 'post-select no-print', 'aria-label': 'Orderly post', onchange: (e) => mutate((d) => { d.assignments[m.staffId] = { ...d.assignments[m.staffId], post: e.target.value || undefined, manual: true }; if (!e.target.value) delete d.assignments[m.staffId].post; }) }) : null)));
      return h('tr', null, h('td', { class: 'l' }, code), dropTarget(td, 'ORDERLY', 'staff'));
    })));
}

// ------------------------------------------------------------ side panel ---
function sidePanel() {
  const A = S.data.assignments;
  const avail = S.day.people.filter((p) => p.available && !A[p.staffId]);
  const mot = avail.filter((p) => p.category === 'mot' && p.section === 'morning');
  const un = avail.filter((p) => !(p.category === 'mot' && p.section === 'morning'));
  const review = S.day.people.filter((p) => p.section === 'review' && !A[p.staffId]);
  const groups = new Map();
  for (const p of un) {
    const k = p.category === 'ot_nurse' ? `${CATS.ot_nurse} · ${p.specialty || '—'}` : CATS[p.category] || p.category;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(p);
  }
  const pool = h('section', { class: 'pool', dataset: { area: 'POOL' } },
    h('h3', null, `Unallocated `, h('span', { class: 'count' }, un.length)),
    un.length ? null : h('p', { class: 'hint' }, 'Everyone available is allocated.'),
    [...groups.entries()].sort().map(([k, list]) => h('div', { class: 'pool-group' }, h('h4', null, k, h('span', { class: 'count' }, list.length)), h('div', { class: 'chips' }, list.map((p) => chip(p.staffId, null))))),
    editable() ? h('button', { class: 'link', onclick: addStaffDialog }, '+ Add staff to this day') : null);
  if (editable()) {
    pool.addEventListener('dragover', (e) => e.preventDefault());
    pool.addEventListener('drop', (e) => { e.preventDefault(); const id = e.dataTransfer.getData('text/plain'); if (id && A[id]) unassign(id); });
    pool.addEventListener('click', (e) => { if (S.selected && A[S.selected] && e.target.closest('.chip') === null) unassign(S.selected); });
  }
  return h('aside', { class: 'side no-print' },
    pool,
    h('section', { class: 'pool mot' }, h('h3', null, 'MOT – Endoscopy (available) ', h('span', { class: 'count' }, mot.length)),
      mot.length ? h('div', { class: 'chips' }, mot.map((p) => chip(p.staffId, null))) : h('p', { class: 'hint' }, 'All MOT staff placed, or none on duty.'),
      h('p', { class: 'hint' }, 'MOT staff stay in the MOT section unless moved by hand.')),
    review.length ? h('section', { class: 'pool review' }, h('h3', null, 'Needs review (unknown code) ', h('span', { class: 'count' }, review.length)),
      h('div', { class: 'chips' }, review.map((p) => chip(p.staffId, null)))) : null,
    legend());
}

function legend() {
  return h('section', { class: 'legend' }, h('h3', null, 'Legend'),
    h('div', { class: 'chips' },
      h('span', { class: 'chip code-D senior' }, 'Senior'), h('span', { class: 'chip code-D' }, 'Junior'),
      h('span', { class: 'chip code-ld' }, '12 h day', h('small', { class: 'code' }, 'd')), h('span', { class: 'chip code-E' }, 'Evening', h('small', { class: 'code' }, 'E')),
      h('span', { class: 'chip code-N' }, 'Night', h('small', { class: 'code' }, 'N')), h('span', { class: 'chip code-D manual' }, 'Placed by hand'), h('span', { class: 'chip code-D dual' }, 'Covers 2 places')),
    h('p', { class: 'hint' }, editable() ? 'Drag a name onto a place, or tap a name and then tap the place. Tapping a selected name opens its options. To have one person cover two rooms, hold Ctrl (or Alt) while dropping, or use "Also cover…".' : 'Tap a name for details.'));
}

function selectionBar() {
  if (!S.selected || !editable()) return null;
  const p = person(S.selected);
  if (!p) return null;
  const a = S.data.assignments[S.selected];
  return h('div', { class: 'selection-bar no-print' },
    S.secondMode
      ? h('span', null, h('b', null, p.displayName), ' — tap the second place they should cover.')
      : h('span', null, h('b', null, p.displayName), ` selected — tap a place to move${a ? ', or the Unallocated list to remove' : ''}.`),
    h('button', { onclick: () => showPerson(S.selected) }, 'Options…'),
    a && !S.secondMode ? h('button', { onclick: () => { S.secondMode = true; draw(); }, title: 'Keep the current place and also cover another room' }, 'Also cover…') : null,
    a ? h('button', { onclick: () => unassign(S.selected) }, 'Unassign') : null,
    h('button', { class: 'link', onclick: () => { S.selected = null; S.secondMode = false; draw(); } }, 'Cancel'));
}

// ---------------------------------------------------------------- dialogs ---
function targetsFor() {
  const out = [];
  for (const r of S.day.rooms) {
    if (r.kind === 'or') {
      out.push([`${r.id}|tl`, `${r.name} — TL`]);
      out.push([`${r.id}|nurse`, `${r.name} — Nurse`]);
      out.push([`${r.id}|an`, `${r.name} — A.N`]);
    } else if (r.kind === 'endo') {
      out.push([`${r.id}|nurse`, `${r.name} — Nurse`]);
      out.push([`${r.id}|an`, `${r.name} — A.N`]);
    } else out.push([`${r.id}|staff`, r.name]);
  }
  for (const [k, a] of Object.entries(SPECIAL_AREAS)) {
    if (a.kind === 'shift') {
      out.push([`${k}|tl`, `${a.name} — Team leader`]);
      out.push([`${k}|staff`, `${a.name} — Staff`]);
    } else out.push([`${k}|staff`, a.name]);
  }
  return out;
}

function areaLabel(area) {
  const r = S.day.rooms.find((x) => x.id === area);
  return r ? r.name : SPECIAL_AREAS[area] ? SPECIAL_AREAS[area].name : area;
}

function placeName(a) {
  if (!a) return 'Unallocated';
  const r = S.day.rooms.find((x) => x.id === a.area);
  const name = r ? r.name : SPECIAL_AREAS[a.area] ? SPECIAL_AREAS[a.area].name : a.area;
  return `${name}${a.role === 'tl' ? ' — TL' : a.role === 'an' ? ' — A.N' : ''}${a.manual ? ' (by hand)' : ''}`;
}

function showPerson(id) {
  const p = person(id) || (S.res.people || []).find((x) => x.staffId === id);
  if (!p) return;
  const a = S.data.assignments[id];
  const info = h('dl', { class: 'details' },
    h('dt', null, 'Full name'), h('dd', null, p.fullName),
    h('dt', null, 'Staff ID'), h('dd', null, id),
    h('dt', null, 'Category'), h('dd', null, CATS[p.category] || p.category || '—'),
    h('dt', null, 'Specialty'), h('dd', null, p.specialty || '—'),
    p.senior !== undefined ? [h('dt', null, 'Seniority'), h('dd', null, p.senior ? 'Senior' : 'Junior')] : null,
    h('dt', null, 'Duty today'), h('dd', null, p.code || '—', p.overridden ? h('small', null, ` (roster: ${p.rosterCode || 'not rostered'}${p.overrideReason ? ` — ${p.overrideReason}` : ''})`) : null),
    h('dt', null, 'Place'), h('dd', null, placeName(a)),
    a && a.also && a.also.length ? [h('dt', null, 'Second place'), h('dd', { class: 'dual-text' }, a.also.map((x) => placeName({ ...x, manual: true })).join(', '))] : null);
  if (!editable()) {
    modal(p.displayName, info);
    return;
  }
  const moveSel = select([['', 'Choose a place…'], ['POOL|', 'Unallocated'], ...targetsFor()], '', { 'aria-label': 'Move to' });
  const codeSel = select([['', 'Choose…'], ...CODES], '', { 'aria-label': 'Duty for today' });
  const reason = h('input', { placeholder: 'Reason (optional)', maxlength: 200 });
  const secondSel = select([['', 'Choose a place…'], ...targetsFor().filter(([v]) => !a || v.split('|')[0] !== a.area)], '', { 'aria-label': 'Also cover' });
  const room = a && S.day.rooms.find((r) => r.id === a.area);
  modal(p.displayName, [
    info,
    h('div', { class: 'form-grid' },
      h('label', null, 'Move to', moveSel),
      h('label', null, 'Change today\'s duty', codeSel),
      h('label', null, 'Reason', reason),
      a ? h('label', null, 'Also cover (second place, highlighted)', secondSel) : null),
  ], {
    actions: [
      a && (room && room.kind === 'or' || ['EVENING', 'NIGHT'].includes(a.area)) && a.role !== 'tl' ? { label: 'Make team leader', onClick: () => makeLeader(id) } : null,
      p.overridden ? { label: 'Restore roster duty', onClick: () => mutate((d) => { delete d.dutyOverrides[id]; if (d.assignments[id] && ['SICK', 'COURSE', 'COMP'].includes(d.assignments[id].area)) delete d.assignments[id]; }) } : null,
      { label: 'Close' },
      {
        label: 'Apply', class: 'primary',
        onClick: () => {
          if (codeSel.value) setDuty(id, codeSel.value, reason.value);
          if (moveSel.value) {
            const [area, role] = moveSel.value.split('|');
            if (area === 'POOL') unassign(id);
            else placeInto(id, area, role, -1);
          }
          if (secondSel.value) {
            const [area, role] = secondSel.value.split('|');
            addSecondPlace(id, area, role);
          }
          S.selected = null;
          draw();
        },
      },
    ].filter(Boolean),
  });
}

function secondPlaceDialog(id, area) {
  const p = person(id);
  const a = S.data.assignments[id];
  modal(`${p ? p.displayName : id} — second place`, h('p', null, `${p ? p.displayName : id} is placed in ${placeName(a)} and also covers ${areaLabel(area)}.`), {
    actions: [
      editable() ? { label: `Remove from ${areaLabel(area)}`, class: 'danger', onClick: () => mutate((d) => dropSecond(d.assignments, id, area)) } : null,
      editable() ? { label: 'More options…', onClick: () => setTimeout(() => showPerson(id), 0) } : null,
      { label: 'Close' },
    ].filter(Boolean),
  });
}

function makeLeader(id) {
  mutate((d) => {
    const a = d.assignments[id];
    for (const [other, b] of Object.entries(d.assignments)) {
      if (other !== id && b.area === a.area && b.role === 'tl') d.assignments[other] = { ...b, role: a.role === 'an' ? 'nurse' : a.role, manual: true };
    }
    d.assignments[id] = { ...a, role: 'tl', manual: true };
  });
}

function roomDialog(roomId) {
  const r = S.day.rooms.find((x) => x.id === roomId);
  const base = (S.settings.rooms || []).find((x) => x.id === roomId) || {};
  const o = (S.data.roomOverrides || {})[roomId] || {};
  // team suggestions: the mapped teams plus today's lists in the timetable
  const known = new Map();
  for (const t of Object.keys(S.settings.teamSpecialty || {})) known.set(specKey(t), t);
  for (const plan of Object.values(S.settings.roomSchedule || {})) {
    const t = plan && plan[S.day.weekday];
    if (t && !/^\s*(closed|no list)\s*$/i.test(t) && !known.has(specKey(t))) known.set(specKey(t), t);
  }
  const closedToday = (S.settings.teamClosures || []).filter((c) => c.date === S.date).map((c) => c.team);
  const inRooms = new Map(S.day.rooms.filter((x) => x.active && x.team && x.id !== roomId).map((x) => [specKey(x.team), x.name]));
  const openTeams = [...known.entries()].filter(([k]) => !closedToday.some((c) => specKey(c) === k)).map(([, t]) => t).sort();
  const specialties = [...new Set([
    ...S.res.directory.filter((s) => s.category === 'ot_nurse' && s.specialty).map((s) => s.specialty),
    ...Object.values(S.settings.teamSpecialty || {}).filter((x) => x && x !== '*' && x !== '-'),
  ])].sort();
  const active = h('input', { type: 'checkbox', checked: r.active });
  const carmIn = h('input', { type: 'checkbox', checked: !!r.carm });
  const placesIn = r.kind === 'single' && can('manage_settings') ? h('input', { type: 'number', min: 1, max: 5, value: r.places || 1, class: 'num' }) : null;
  const teamIn = h('input', { list: 'team-list', value: r.team || '', placeholder: 'e.g. GS IV' });
  const specSel = select([['', '— from the team / room default —'], ['*', 'Any specialty (open room)'], ['-', 'No OT staff (outside team, e.g. IR, brings its own)'], ...specialties], o.noStaff ? '-' : o.anySpecialty ? '*' : o.specialty || '', {});
  modal(`${r.name} — ${fmtDate(S.date)}`, [
    h('datalist', { id: 'team-list' }, openTeams.map((t) => h('option', { value: t }, inRooms.has(specKey(t)) ? `today in ${inRooms.get(specKey(t))}` : ''))),
    r.note ? h('p', null, h('b', null, r.note)) : null,
    h('p', { class: 'hint' }, `Weekly plan: ${(S.settings.roomSchedule || {})[roomId]?.[S.day.weekday] || 'none'} · Default specialty: ${base.specialty || (base.anySpecialty ? 'any' : 'none')}`),
    closedToday.length ? h('p', { class: 'hint' }, `Closed today (schedule): ${closedToday.join(', ')}`) : null,
    r.carm ? h('p', { class: 'hint' }, 'C-arm (X-ray) priority today.') : null,
    h('label', { class: 'check' }, active, r.kind === 'single' && r.staffCategory === 'anaesthesia' ? ' Patient needs anaesthesia today (open the list: Generate places one anaesthesia staff)' : ' Room open today'),
    r.noStaff ? h('p', { class: 'hint' }, 'Today this room is used by an outside team with its own staff: no OT staff are allocated to it.') : null,
    r.kind === 'or' || r.kind === 'endo' ? h('label', { class: 'check' }, carmIn, ' C-arm (X-ray) priority today') : null,
    placesIn ? h('label', null, 'Staff places today (administrator)', placesIn) : r.kind === 'single' ? h('p', { class: 'hint' }, `${r.places || 1} place(s). Only an administrator can add places.`) : null,
    h('label', null, 'Team today', teamIn),
    r.kind === 'or' ? h('label', null, 'Nursing specialty (overrides the team mapping)', specSel) : null,
    r.inactiveReason ? h('p', { class: 'hint' }, r.inactiveReason) : null,
  ], {
    actions: [
      S.data.roomOverrides && S.data.roomOverrides[roomId] ? { label: 'Reset to plan', onClick: () => mutate((d) => { delete d.roomOverrides[roomId]; }) } : null,
      { label: 'Cancel' },
      {
        label: 'Apply', class: 'primary',
        onClick: () => mutate((d) => {
          d.roomOverrides = d.roomOverrides || {};
          const next = {};
          if (active.checked !== r.active || o.active !== undefined) next.active = active.checked;
          const plannedCarm = ((S.settings.carmSchedule || {})[roomId] || []).includes(S.day.weekday);
          if (carmIn.checked !== plannedCarm) next.carm = carmIn.checked;
          if (placesIn && Number(placesIn.value) !== (base.places || 1)) next.places = Math.max(1, Math.min(5, Number(placesIn.value) || 1));
          else if (!placesIn && o.places !== undefined) next.places = o.places;
          const scheduled = (S.settings.roomSchedule || {})[roomId]?.[S.day.weekday] || null;
          if ((teamIn.value.trim() || null) !== scheduled) next.team = teamIn.value.trim();
          if (specSel.value === '-') next.noStaff = true;
          else if (specSel.value === '*') next.anySpecialty = true;
          else if (specSel.value) next.specialty = specSel.value;
          if (Object.keys(next).length) d.roomOverrides[roomId] = next;
          else delete d.roomOverrides[roomId];
          if (!active.checked) {
            // closing a room returns its staff to the unallocated list
            for (const [id, a] of Object.entries(d.assignments)) {
              if (a.area === roomId) delete d.assignments[id];
              else dropSecond(d.assignments, id, roomId);
            }
          }
        }),
      },
    ].filter(Boolean),
  });
}

function addStaffDialog() {
  const inDay = new Set(S.day.people.filter((p) => p.available).map((p) => p.staffId));
  const candidates = S.res.directory.filter((s) => !inDay.has(s.staffId));
  const search = h('input', { type: 'search', placeholder: 'Search name or ID', autofocus: true });
  const list = h('div', { class: 'pick-list' });
  const codeSel = select(CODES.slice(0, 5), 'D');
  const reason = h('input', { placeholder: 'Reason', value: 'Added for this day' });
  let chosen = null;
  const renderList = () => {
    const q = search.value.trim().toLowerCase();
    clear(list, candidates.filter((s) => !q || s.fullName.toLowerCase().includes(q) || s.staffId.includes(q)).slice(0, 40).map((s) => {
      const p = S.day.people.find((x) => x.staffId === s.staffId);
      return h('button', { class: `pick${chosen === s.staffId ? ' on' : ''}`, onclick: () => { chosen = s.staffId; renderList(); } },
        `${s.fullName} (${s.staffId})`, h('small', null, ` ${CATS[s.category] || ''}${s.specialty ? ` · ${s.specialty}` : ''}${p ? ` · roster: ${p.code}` : ' · not rostered'}`));
    }));
  };
  search.addEventListener('input', renderList);
  renderList();
  modal('Add staff to this day', [search, list, h('div', { class: 'form-grid' }, h('label', null, 'Duty', codeSel), h('label', null, 'Reason', reason))], {
    actions: [{ label: 'Cancel' }, {
      label: 'Add', class: 'primary', keepOpen: true,
      onClick: (e, close) => {
        if (!chosen) { toast('Choose a staff member.', 'error'); return; }
        setDuty(chosen, codeSel.value, reason.value);
        close();
      },
    }],
  });
}

// ------------------------------------------------------------- generate ---
async function generate() {
  const A = S.data.assignments;
  const manual = Object.values(A).filter((a) => a.manual).length;
  const run = (preserveManual) => {
    mutate((d) => {
      const { assignments, notes } = generateAllocation(S.day, S.settings, d, { preserveManual, history: S.res.history || {} });
      d.assignments = assignments;
      if (notes.length) setTimeout(() => toast(notes.join(' '), 'info', 7000), 0);
    });
    toast('Allocation generated. Review the checks, adjust, then save.', 'ok');
  };
  if (!Object.keys(A).length) return run(true);
  modal('Generate allocation', [
    h('p', null, `Automatic placements will be recalculated from the rules.`),
    manual ? h('p', null, h('b', null, `${manual} manual change(s)`), ' will be kept. Duty changes (sick leave, courses, added staff) and today\'s room settings are always kept.') : null,
  ], {
    actions: [
      { label: 'Cancel' },
      manual ? { label: 'Reset manual changes too', class: 'danger', onClick: async () => { if (await confirmDialog('Reset manual changes?', `This discards ${manual} manual placement(s) and regenerates everything. You can still undo before saving.`, { danger: true, okLabel: 'Reset and generate' })) run(false); } } : null,
      { label: manual ? 'Regenerate, keep manual changes' : 'Regenerate', class: 'primary', onClick: () => run(true) },
    ].filter(Boolean),
  });
}

// ----------------------------------------------------------------- saving ---
async function save(action, acknowledgements) {
  const data = structuredClone(S.data);
  if (acknowledgements) data.acknowledgements = acknowledgements;
  try {
    const res = await put(`/api/day/${S.date}`, { baseVersion: S.version, data, action });
    S.version = res.version;
    S.status = res.status;
    S.res.updatedBy = res.updatedBy;
    S.res.updatedAt = res.updatedAt;
    S.res.publishedBy = res.publishedBy;
    S.res.publishedAt = res.publishedAt;
    S.data = structuredClone(res.data);
    S.dirty = false;
    recompute();
    draw();
    toast(action === 'publish' ? 'Allocation published.' : action === 'unpublish' ? 'Allocation unpublished (now a draft).' : 'Draft saved.', 'ok');
    return true;
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) {
      modal('Changed by someone else', [h('p', null, e.message), h('p', null, 'Your changes have not been saved. Reload to see the current version; you will then need to redo your changes.')], {
        actions: [{ label: 'Keep editing' }, { label: 'Reload (discard mine)', class: 'danger', onClick: () => load(S.date) }],
      });
    } else if (e instanceof ApiError && e.status === 422) {
      modal('Cannot publish yet', [h('p', null, e.message), h('ul', null, (e.body.issues || []).map((i) => h('li', null, i.message)))]);
    } else {
      toast(e.message, 'error', 6000);
    }
    return false;
  }
}

function publishDialog() {
  const v = S.validation;
  const crit = v.issues.filter((i) => i.severity === 'critical');
  const short = v.issues.filter((i) => i.severity === 'shortage');
  const acks = { ...(S.data.acknowledgements || {}) };
  const boxes = short.map((i) => {
    const cb = h('input', { type: 'checkbox', checked: !!acks[i.key] });
    cb.addEventListener('change', () => { if (cb.checked) acks[i.key] = { message: i.message }; else delete acks[i.key]; refresh(); });
    return h('label', { class: 'check ack' }, cb, ' ', i.message);
  });
  const allBtn = h('button', { class: 'link', onclick: () => { for (const i of short) acks[i.key] = acks[i.key] || { message: i.message }; boxes.forEach((b) => { b.querySelector('input').checked = true; }); refresh(); } }, 'Acknowledge all');
  const pub = h('button', { class: 'publish' }, 'Publish');
  const refresh = () => { pub.disabled = crit.length > 0 || short.some((i) => !acks[i.key]); };
  const dlg = modal(`Finalize & publish — ${fmtDate(S.date)}`, [
    crit.length ? [h('h3', { class: 'critical-text' }, `${crit.length} conflict(s) must be corrected first`), h('ul', null, crit.map((i) => h('li', null, i.message)))] : h('p', null, '✓ No conflicts.'),
    short.length ? [h('h3', null, `Acknowledge ${short.length} shortage(s) / item(s)`), h('p', { class: 'hint' }, `Recorded with your name (${state.user.displayName}) and the time.`), allBtn, h('div', { class: 'acks' }, boxes)] : h('p', null, '✓ Nothing to acknowledge.'),
    h('p', { class: 'hint' }, 'Publishing makes this sheet visible to read-only users. Any later change turns it back into a draft until published again.'),
  ], { wide: true, actions: [{ label: 'Cancel' }] });
  pub.addEventListener('click', async () => {
    pub.disabled = true;
    if (await save('publish', acks)) dlg.close();
    else refresh();
  });
  dlg.el.querySelector('.modal-actions').append(pub);
  refresh();
}

async function exportXlsx() {
  if (S.dirty && !(await confirmDialog('Unsaved changes', 'The Excel file is made from the last saved version. Export it anyway?', { okLabel: 'Export saved version' }))) return;
  try {
    const res = await api('GET', `/api/day/${S.date}/export.xlsx`, undefined, { raw: true });
    download(await res.blob(), `OT-allocation-${S.date}.xlsx`);
  } catch (e) {
    toast(e.message, 'error');
  }
}

const ACTIONS = { 'allocation.draft': 'Saved draft', 'allocation.publish': 'Published', 'allocation.unpublish': 'Unpublished', 'allocation.export': 'Exported Excel' };

async function showChangeLog() {
  let entries;
  try {
    ({ entries } = await get(`/api/day/${S.date}/log`));
  } catch (e) {
    toast(e.message, 'error');
    return;
  }
  const names = new Map((S.res.directory || []).map((x) => [x.staffId, x.fullName]));
  for (const p of S.day.people) names.set(p.staffId, p.displayName);
  const who = (id) => `${names.get(id) || id}`;
  const place = (t) => {
    if (!t) return 'unallocated';
    const [area, role] = t.split('/');
    return `${areaLabel(area)}${role === 'tl' ? ' (TL)' : role === 'an' ? ' (A.N)' : ''}`;
  };
  const lines = (c) => {
    if (!c || typeof c !== 'object') return [];
    const out = [];
    if (Array.isArray(c)) { // older entries: list of moves
      for (const m of c) out.push(`${who(m.staffId)}: ${place(m.from)} → ${place(m.to)}`);
      return out;
    }
    if (c.layout) out.push(`Layout: ${c.layout.from} → ${c.layout.to} (weekend / holiday layout has no rooms)`);
    for (const m of Array.isArray(c.moves) ? c.moves : []) {
      if ('secondTo' in m || 'secondFrom' in m) out.push(`${who(m.staffId)}: second place ${m.secondFrom ? m.secondFrom.split(', ').map(place).join(', ') : 'none'} → ${m.secondTo ? m.secondTo.split(', ').map(place).join(', ') : 'none'}`);
      else out.push(`${who(m.staffId)}: ${place(m.from)} → ${place(m.to)}`);
    }
    for (const d of Array.isArray(c.duties) ? c.duties : []) out.push(`${who(d.staffId)}: duty ${d.from || 'roster'} → ${d.to || 'roster'}${d.reason ? ` (${d.reason})` : ''}`);
    for (const r of Array.isArray(c.rooms) ? c.rooms : []) {
      const t = r.to;
      out.push(`${areaLabel(r.room)}: ${!t ? 'back to plan' : [t.active === false ? 'closed' : t.active ? 'opened' : null, t.team ? `team ${t.team}` : null, t.anySpecialty ? 'any specialty' : t.specialty ? `specialty ${t.specialty}` : null].filter(Boolean).join(', ')}`);
    }
    for (const a of Array.isArray(c.acknowledged) ? c.acknowledged : []) out.push(`Acknowledged: ${a.message || a.key}`);
    if (c.notes) out.push('Notes changed');
    for (const k of ['moves', 'duties', 'rooms']) if (c[k] && c[k].count) out.push(`${c[k].count} ${k} changed`);
    return out;
  };
  modal(`Change log — ${fmtDate(S.date)}`, entries.length ? h('ol', { class: 'changelog' }, entries.map((e) => {
    const d = e.detail || {};
    const ls = lines(d.changes);
    return h('li', null,
      h('div', { class: 'cl-head' }, h('b', null, e.username || '—'), ` · ${ACTIONS[e.action] || e.action}${d.version ? ` (version ${d.version})` : ''}${d.note && !['draft', 'publish', 'unpublish'].includes(d.note) ? ` · ${d.note}` : ''}`, h('span', { class: 'cl-time' }, fmtTime(e.at))),
      ls.length ? h('ul', null, ls.slice(0, 60).map((l) => h('li', null, l)), ls.length > 60 ? h('li', null, `… ${ls.length - 60} more`) : null) : null);
  })) : h('p', null, 'No changes recorded for this day yet.'), { wide: true });
}

async function showHistory() {
  const { versions } = await get(`/api/day/${S.date}/versions`);
  modal(`Saved versions — ${fmtDate(S.date)}`, versions.length ? h('table', { class: 'grid' },
    h('thead', null, h('tr', null, ['Version', 'Status', 'Saved by', 'When', 'Note', ''].map((t) => h('th', null, t)))),
    h('tbody', null, versions.map((v) => h('tr', null, h('td', null, v.version), h('td', null, v.status), h('td', null, v.savedBy), h('td', null, fmtTime(v.savedAt)), h('td', null, v.note || ''),
      h('td', null, h('button', { class: 'link', onclick: (e) => { e.target.closest('dialog').remove(); viewVersion(v.id); } }, 'View')))))) : h('p', null, 'No saved versions yet.'), { wide: true });
}

async function viewVersion(id) {
  if (S.dirty && !(await confirmDialog('Unsaved changes', 'Viewing an old version will discard your unsaved changes.', { danger: true, okLabel: 'Discard and view' }))) return;
  const { version } = await get(`/api/day/${S.date}/versions/${id}`);
  S.viewingVersion = version;
  S.data = structuredClone(version.data);
  S.dirty = false;
  S.undo = [];
  S.redo = [];
  recompute();
  draw();
}

async function restoreViewed() {
  const v = S.viewingVersion;
  if (!(await confirmDialog('Restore version', `Restore version ${v.version} as the current draft? The current version stays in the history.`, { okLabel: 'Restore' }))) return;
  try {
    await post(`/api/day/${S.date}/versions/${v.id}/restore`, { baseVersion: S.res.version });
    toast(`Version ${v.version} restored as a draft.`, 'ok');
    load(S.date);
  } catch (e) {
    toast(e.message, 'error');
  }
}

// keyboard shortcuts
window.addEventListener('keydown', (e) => {
  if (!S || !root.isConnected || !editable()) return;
  if (e.target.matches('input, select, textarea')) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); if (S.dirty) save('draft'); }
  if (e.key === 'Escape' && S.selected) { S.selected = null; draw(); }
});
