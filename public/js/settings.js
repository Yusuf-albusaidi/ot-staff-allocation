// Administrator settings: rules, rooms, weekly room plan, team mapping,
// closures, fixed assignments, orderly posts, roster group rules.
import { h, clear, toast, spinner, select, confirmDialog, fmtTime } from './ui.js';
import { api, get, put } from './api.js';
import { state, setLeaveGuard } from './app.js';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const KINDS = [['or', 'Operating room (TL + nurses + A.N)'], ['recovery', 'Recovery / list with minimum'], ['endo', 'Endoscopy room'], ['single', 'Single place'], ['list', 'Free list']];
const SECTIONS = [['main_ot', 'Main OT'], ['recovery', 'Recovery'], ['mot', 'MOT'], ['dot', 'DOT'], ['special', 'MRI / Cath / IR']];
const CATS = [['ot_nurse', 'OT nurse'], ['ot_admin', 'OT management'], ['anaesthesia', 'Anaesthesia / RR'], ['mot', 'MOT'], ['orderly', 'Orderly'], ['unknown', 'Unknown']];
let root;
let cfg;
let pending;
let staff;
let dirty = false;

export async function render(main) {
  root = main;
  clear(main, spinner());
  const [s, st] = await Promise.all([get('/api/settings'), get('/api/staff')]);
  cfg = structuredClone(s.settings);
  pending = s.pending;
  staff = st.staff;
  dirty = false;
  setLeaveGuard(() => dirty);
  draw();
}

const touch = () => { dirty = true; saveBtn.disabled = false; };
let saveBtn;

function draw() {
  saveBtn = h('button', { class: 'primary', disabled: !dirty, onclick: save }, 'Save settings');
  clear(root, h('div', { class: 'page settings' },
    h('div', { class: 'row-between sticky-actions' }, h('h2', null, 'Settings'), saveBtn),
    confirmations(), general(), rooms(), schedule(), teams(), closures(), fixed(), orderlies(), groupRules()));
}

async function save() {
  const patch = structuredClone(cfg);
  for (const f of Object.values(patch.fixed || {})) delete f.resolved;
  if (patch.orderlyUnits) { delete patch.orderlyUnits.resolved; delete patch.orderlyUnits.mainIds; }
  try {
    const res = await put('/api/settings', { settings: patch });
    cfg = structuredClone(res.settings);
    dirty = false;
    toast('Settings saved.', 'ok');
    draw();
  } catch (e) {
    toast(e.message, 'error', 6000);
  }
}

function section(title, intro, ...content) {
  return h('section', { class: 'panel' }, h('h3', null, title), intro ? h('p', { class: 'hint' }, intro) : null, ...content);
}
function num(value, on, attrs = {}) {
  return h('input', { type: 'number', value: value ?? '', class: 'num', ...attrs, oninput: (e) => { on(e.target.value === '' ? null : Number(e.target.value)); touch(); } });
}
function text(value, on, attrs = {}) {
  return h('input', { value: value ?? '', ...attrs, oninput: (e) => { on(e.target.value); touch(); } });
}
function check(value, on, label) {
  return h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!value, onchange: (e) => { on(e.target.checked); touch(); } }), label ? ` ${label}` : '');
}

function confirmations() {
  cfg.confirmed = cfg.confirmed || {};
  return section('Pending hospital confirmations', 'These defaults are not yet confirmed by the hospital. Tick each item once it has been checked and the settings below match hospital practice.',
    h('ul', { class: 'checklist' }, pending.map((p) => {
      const c = cfg.confirmed[p.key];
      return h('li', null, check(!!c, (v) => { if (v) cfg.confirmed[p.key] = { by: state.user.username, at: new Date().toISOString() }; else delete cfg.confirmed[p.key]; }, p.text),
        c ? h('small', null, ` — confirmed by ${c.by}, ${fmtTime(c.at)}`) : null);
    })));
}

function general() {
  const ss = cfg.shiftSections;
  return section('Rules', null,
    h('div', { class: 'form-grid' },
      h('label', null, 'Hospital time zone (for "tomorrow")', text(cfg.hospitalTimezone, (v) => { cfg.hospitalTimezone = v; })),
      h('label', null, 'Senior staff: IDs below (13000 = up to 12999)', num(cfg.seniority.thresholdId, (v) => { cfg.seniority.thresholdId = v; }, { min: 0 }))),
    h('p', { class: 'hint' }, 'Lower staff IDs are generally more senior. Individual staff can be set senior or junior in the Staff Directory.'),
    h('h4', null, 'Where each duty code is shown'),
    h('div', { class: 'form-grid five' }, ['D', 'd', 'E', 'N', 'n'].map((c) => h('label', null, `Code ${c}`, select([['morning', 'Morning rooms'], ['evening', 'Evening section'], ['night', 'Night section']], ss[c], { onchange: (e) => { ss[c] = e.target.value; touch(); } })))),
    h('h4', null, 'Weekend layout'),
    h('div', { class: 'days' }, DAYS.map((d, wd) => h('label', { class: 'day' }, h('input', { type: 'checkbox', checked: (cfg.weekendDays ?? [5, 6]).includes(wd), onchange: (e) => { const set = new Set(cfg.weekendDays ?? [5, 6]); if (e.target.checked) set.add(wd); else set.delete(wd); cfg.weekendDays = [...set].sort(); touch(); } }), ` ${d} `))),
    h('p', { class: 'hint' }, 'On these days there is no room or specialty distribution: the sheet lists who is on duty in each shift and who is team leader. Any single day (e.g. a public holiday) can be switched on the day sheet.'),
    check(cfg.allowCrossSpecialty !== false, (v) => { cfg.allowCrossSpecialty = v; }, 'Fill spare places with nurses of other specialties, once every room has at least 2 of its own specialty (otherwise only by hand, and mixing must be acknowledged).'),
    h('div', { class: 'form-grid' },
      h('label', null, 'Rotation: days of previous allocations to look at', num(cfg.rotationDays ?? 14, (v) => { cfg.rotationDays = v; }, { min: 0, max: 60 })),
      h('label', null, 'Orientation of new staff (months, shown with *)', num(cfg.orientationMonths ?? 3, (v) => { cfg.orientationMonths = v; }, { min: 1, max: 12 }))),
    h('p', { class: 'hint' }, 'When generating, people who were in a room recently are moved to another room of their own specialty where possible, so staff see different rooms. 0 turns rotation off.'));
}

function rooms() {
  const body = h('tbody', null, cfg.rooms.map((r, i) => h('tr', null,
    h('td', null, text(r.id, (v) => { r.id = v.trim(); }, { class: 'short', 'aria-label': 'Room id' })),
    h('td', null, text(r.name, (v) => { r.name = v; }, { class: 'mid', 'aria-label': 'Room name' })),
    h('td', null, select(SECTIONS, r.section, { onchange: (e) => { r.section = e.target.value; touch(); } })),
    h('td', null, select(KINDS, r.kind, { onchange: (e) => { r.kind = e.target.value; touch(); } })),
    h('td', null, check(r.active !== false, (v) => { r.active = v; })),
    h('td', { class: 'days' }, DAYS.map((d, wd) => h('label', { class: 'day', title: d }, h('input', { type: 'checkbox', checked: !r.activeDays || r.activeDays.includes(wd), onchange: (e) => { const set = new Set(r.activeDays || [0, 1, 2, 3, 4, 5, 6]); if (e.target.checked) set.add(wd); else set.delete(wd); r.activeDays = [...set].sort(); touch(); } }), d[0]))),
    h('td', null, check(r.autoFill, (v) => { r.autoFill = v; })),
    h('td', null, r.kind === 'or' ? text(r.specialty, (v) => { r.specialty = v || null; }, { class: 'mid', list: 'spec-list', placeholder: 'from weekly plan' }) : ''),
    h('td', null, r.kind === 'or' ? check(r.anySpecialty, (v) => { r.anySpecialty = v; }) : ''),
    h('td', null, r.kind === 'or' ? num(r.maxNurses ?? 3, (v) => { r.maxNurses = v; }, { min: 0, max: 3 }) : ''),
    h('td', null, r.kind === 'or' ? num(r.minNurses ?? 0, (v) => { r.minNurses = v; }, { min: 0, max: 3 }) : ''),
    h('td', null, r.kind === 'or' ? check(r.needsAnaesthesia !== false, (v) => { r.needsAnaesthesia = v; }) : ''),
    h('td', null, r.kind === 'recovery' ? num(r.minStaff ?? 0, (v) => { r.minStaff = v; }, { min: 0 })
      : r.kind === 'single' ? h('span', { title: 'Places (staff) on a list day' }, num(r.places ?? 1, (v) => { r.places = Math.max(1, v || 1); }, { min: 1, max: 5 }), r.listOnly ? h('small', { class: 'hint' }, ' list days only') : null) : ''),
    h('td', null, r.kind === 'recovery' ? select([['mix', 'Senior/junior mix'], ['senior', 'Most senior first']], r.pick || 'senior', { onchange: (e) => { r.pick = e.target.value; touch(); } }) : ''),
    h('td', null, num(r.floor, (v) => { r.floor = v; }, { min: 0, max: 20 })),
    h('td', null, num(r.priority, (v) => { r.priority = v; })),
    h('td', null, h('button', { class: 'link danger', onclick: async () => { if (await confirmDialog('Remove room', `Remove ${r.name}? Saved allocations that use it will show its staff as an unknown area.`, { danger: true, okLabel: 'Remove' })) { cfg.rooms.splice(i, 1); touch(); draw(); } } }, 'Remove')))));
  const specialties = [...new Set(staff.filter((s) => s.category === 'ot_nurse').map((s) => s.specialty).filter(Boolean))].sort();
  return section('Rooms and areas', 'Priority decides the order rooms are filled (lower first). Recovery rooms are filled from the anaesthesia/recovery pool before operating rooms get their A.N. A room only gets OT nurses automatically when it has a specialty for the day (from the weekly plan, its default specialty, or "any specialty").',
    h('datalist', { id: 'spec-list' }, specialties.map((s) => h('option', { value: s }))),
    h('div', { class: 'table-wrap' }, h('table', { class: 'grid compact' },
      h('thead', null, h('tr', null, ['ID', 'Name', 'Section', 'Type', 'Active', 'Days', 'Auto-fill', 'Default specialty', 'Any specialty', 'Max nurses', 'Min nurses', 'Needs A.N', 'Min staff / places', 'Pick', 'Floor', 'Priority', ''].map((t) => h('th', null, t)))),
      body)),
    h('button', { onclick: () => { cfg.rooms.push({ id: `ROOM${cfg.rooms.length + 1}`, name: 'New room', section: 'main_ot', kind: 'or', active: true, activeDays: [0, 1, 2, 3, 4], maxNurses: 3, minNurses: 2, needsAnaesthesia: true, autoFill: true, priority: 40 }); touch(); draw(); } }, '+ Add room'));
}

function schedule() {
  cfg.roomSchedule = cfg.roomSchedule || {};
  cfg.carmSchedule = cfg.carmSchedule || {};
  const rooms = cfg.rooms.filter((r) => ['or', 'endo'].includes(r.kind) || r.section === 'special');
  const teams = Object.keys(cfg.teamSpecialty || {});
  const carmBox = (r, wd, d) => {
    const days = cfg.carmSchedule[r.id] || [];
    return h('label', { class: 'carm-check', title: `C-arm priority: ${r.name} ${d}` }, h('input', {
      type: 'checkbox', checked: days.includes(wd), 'aria-label': `C-arm ${r.name} ${d}`,
      onchange: (e) => {
        const set = new Set(cfg.carmSchedule[r.id] || []);
        if (e.target.checked) set.add(wd); else set.delete(wd);
        if (set.size) cfg.carmSchedule[r.id] = [...set].sort(); else delete cfg.carmSchedule[r.id];
        touch();
      },
    }), 'C-arm');
  };
  return section('Weekly room timetable', 'Surgical team (list) for each room and weekday, from the approved OR timetable. Write "Closed" or "No list" to close the room that day; an empty cell uses the room\'s default. Tick C-arm for days with C-arm (X-ray) priority. Team leaders can change a single day from the daily page.',
    h('datalist', { id: 'team-list' }, teams.map((t) => h('option', { value: t })), h('option', { value: 'Closed' }), h('option', { value: 'No list' })),
    h('div', { class: 'table-wrap' }, h('table', { class: 'grid compact timetable' },
      h('thead', null, h('tr', null, h('th', null, 'Room'), DAYS.map((d) => h('th', null, d)))),
      h('tbody', null, rooms.map((r) => h('tr', null, h('th', null, r.name), DAYS.map((d, wd) => h('td', null,
        text((cfg.roomSchedule[r.id] || {})[wd], (v) => {
          cfg.roomSchedule[r.id] = cfg.roomSchedule[r.id] || {};
          if (v.trim()) cfg.roomSchedule[r.id][wd] = v.trim();
          else delete cfg.roomSchedule[r.id][wd];
        }, { list: 'team-list', class: 'mid', 'aria-label': `${r.name} ${d}` }),
        carmBox(r, wd, d)))))))));
}

function teams() {
  const entries = Object.entries(cfg.teamSpecialty || {});
  const specialties = [...new Set(staff.filter((s) => s.category === 'ot_nurse').map((s) => s.specialty).filter(Boolean))].sort();
  const rows = entries.map(([team, spec]) => h('tr', null,
    h('td', null, team),
    h('td', null, select([['', '— not mapped —'], ['*', 'Any specialty (open room)'], ['-', 'No OT staff (team brings its own, e.g. IR)'], ...specialties, ...(spec && spec !== '*' && spec !== '-' && !specialties.includes(spec) ? [spec] : [])], spec || '', { onchange: (e) => { cfg.teamSpecialty[team] = e.target.value || null; touch(); } })),
    h('td', null, h('button', { class: 'link danger', onclick: () => { delete cfg.teamSpecialty[team]; touch(); draw(); } }, 'Remove'))));
  const newTeam = h('input', { placeholder: 'New team, e.g. Plastic' });
  return section('Surgical team → nursing specialty', 'Which nursing specialty (roster section) staffs each surgical team. A team also covers longer names that start with it ("Ortho" covers "Ortho Knee/Hip"). Suggested defaults — please confirm.',
    h('table', { class: 'grid compact' }, h('thead', null, h('tr', null, h('th', null, 'Team'), h('th', null, 'Nursing specialty'), h('th', null, ''))), h('tbody', null, rows)),
    h('div', { class: 'inline' }, newTeam, h('button', { onclick: () => { const t = newTeam.value.trim(); if (!t) return; cfg.teamSpecialty[t] = null; touch(); draw(); } }, 'Add team')));
}

function closures() {
  cfg.teamClosures = cfg.teamClosures || [];
  const date = h('input', { type: 'date' });
  const team = h('input', { list: 'team-list', placeholder: 'Team or area (e.g. GS IV, MRI)' });
  const bulk = h('textarea', { rows: 3, placeholder: 'Paste lines: 2027-06-14, GS IV' });
  const file = h('input', { type: 'file', accept: '.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', class: 'hidden-file', onchange: () => importSchedule(file) });
  const list = [...cfg.teamClosures].sort((a, b) => a.date.localeCompare(b.date) || a.team.localeCompare(b.team));
  const byMonth = new Map();
  for (const c of list) {
    const k = c.date.slice(0, 7);
    if (!byMonth.has(k)) byMonth.set(k, new Map());
    const m = byMonth.get(k);
    if (!m.has(c.date)) m.set(c.date, []);
    m.get(c.date).push(c);
  }
  const remove = (c) => { cfg.teamClosures = cfg.teamClosures.filter((x) => x !== c); touch(); draw(); };
  return section('Closed rooms by date', 'Like the summer closed-rooms schedule: on these dates the room running this team (or the named area, e.g. MRI) is closed automatically. Import the schedule workbook, review, then save settings.',
    h('div', { class: 'inline' },
      h('button', { onclick: () => file.click() }, 'Import schedule (.xlsx)…'), file,
      list.length ? h('button', { class: 'link danger', onclick: async () => { if (await confirmDialog('Remove all closures', `Remove all ${list.length} closures?`, { danger: true, okLabel: 'Remove all' })) { cfg.teamClosures = []; touch(); draw(); } } }, 'Remove all') : null),
    list.length ? [...byMonth.entries()].map(([month, days]) => h('details', { class: 'closures' },
      h('summary', null, `${new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })} — ${[...days.values()].reduce((n, x) => n + x.length, 0)} closures on ${days.size} days`),
      h('table', { class: 'grid compact' }, h('tbody', null, [...days.entries()].map(([d, cs]) => h('tr', null,
        h('td', null, `${DAYS[new Date(`${d}T00:00:00Z`).getUTCDay()]} ${d}`),
        h('td', null, h('div', { class: 'chips wrap' }, cs.map((c) => h('span', { class: 'tag' }, c.team, h('button', { class: 'icon', 'aria-label': `Remove ${c.team}`, onclick: () => remove(c) }, '×'))))))))))) : h('p', { class: 'hint' }, 'None.'),
    h('div', { class: 'inline' }, date, team, h('button', { onclick: () => { if (!date.value || !team.value.trim()) return; cfg.teamClosures.push({ date: date.value, team: team.value.trim() }); touch(); draw(); } }, 'Add')),
    h('details', null, h('summary', null, 'Add many'), bulk, h('button', {
      onclick: () => {
        let n = 0;
        for (const line of bulk.value.split('\n')) {
          const m = /^\s*(\d{4}-\d{2}-\d{2})\s*[,;\t]\s*(.+?)\s*$/.exec(line);
          if (m) { cfg.teamClosures.push({ date: m[1], team: m[2] }); n++; }
        }
        toast(`${n} closure(s) added.`, n ? 'ok' : 'error');
        if (n) { touch(); draw(); }
      },
    }, 'Add lines')));
}

async function importSchedule(input) {
  const f = input.files && input.files[0];
  input.value = '';
  if (!f) return;
  let r;
  try {
    r = await api('POST', '/api/settings/closures/parse', f);
  } catch (e) {
    toast(e.message, 'error', 6000);
    return;
  }
  if (!r.ok) {
    toast((r.issues || []).map((i) => i.message).join(' ') || 'The schedule could not be read.', 'error', 8000);
    return;
  }
  const inRange = cfg.teamClosures.filter((c) => c.date >= r.from && c.date <= r.to);
  const replace = await confirmDialog('Import closed-rooms schedule', [
    h('p', null, `${f.name}: ${r.closures.length} closures on ${r.days} days, ${r.from} to ${r.to} (year ${r.year}, worked out from the weekdays).`),
    r.issues.length ? h('ul', { class: 'issues-mini' }, r.issues.map((i) => h('li', null, i.message))) : null,
    inRange.length ? h('p', null, `${inRange.length} existing closures in this period will be replaced.`) : null,
    h('p', { class: 'hint' }, 'Nothing is saved until you press "Save settings".'),
  ], { okLabel: 'Use this schedule' });
  if (!replace) return;
  cfg.teamClosures = [...cfg.teamClosures.filter((c) => c.date < r.from || c.date > r.to), ...r.closures];
  touch();
  draw();
  toast(`${r.closures.length} closures loaded. Review and save settings.`, 'ok');
}

function fixed() {
  const active = staff.filter((s) => s.active);
  const label = (id) => { const s = staff.find((x) => x.staffId === id); return s ? `${s.fullName} (${id})` : id; };
  return section('Fixed administrative and reception assignments', 'Designated staff are placed when they are on morning duty. If they are not available the sheet shows a warning and a replacement can be chosen by hand. "One" uses the first available person in the list order.',
    h('datalist', { id: 'staff-list' }, active.map((s) => h('option', { value: s.staffId }, `${s.fullName}`))),
    Object.entries(cfg.fixed).map(([key, f]) => {
      const add = h('input', { list: 'staff-list', placeholder: 'Staff ID', class: 'mid' });
      const resolved = (f.resolved || []).filter((r) => r.staffId);
      return h('div', { class: 'fixed-row' },
        h('h4', null, f.label || key, f.area ? h('small', { class: 'hint' }, ` — placed in ${f.area === 'OTHER' ? 'Others' : f.area}; can be moved by hand on any day`) : null),
        h('div', { class: 'chips wrap' },
          (f.staffIds && f.staffIds.length && !resolved.length ? f.staffIds : []).map((id, i) => h('span', { class: 'tag' }, label(id), h('button', { class: 'icon', 'aria-label': 'Remove', onclick: () => { f.staffIds.splice(i, 1); touch(); draw(); } }, '×'))),
          resolved.map((r) => h('span', { class: 'tag auto', title: `Matched automatically from the name "${r.hint}"` }, `${r.fullName} (${r.staffId}) · auto`)),
          (f.resolved || []).filter((r) => !r.staffId).map((r) => h('span', { class: 'tag warn' }, `"${r.hint}": ${r.matches ? `${r.matches} matches — choose by ID` : 'not found'}`))),
        h('div', { class: 'inline' },
          add, h('button', { onclick: () => { const id = add.value.trim(); if (!staff.some((s) => s.staffId === id)) { toast('Unknown staff ID.', 'error'); return; } f.staffIds = resolved.length ? resolved.map((r) => r.staffId) : (f.staffIds || []); if (!f.staffIds.includes(id)) f.staffIds.push(id); f.resolved = []; touch(); draw(); } }, 'Add'),
          resolved.length ? h('button', { class: 'link', onclick: () => { f.staffIds = resolved.map((r) => r.staffId); f.resolved = []; touch(); draw(); } }, 'Keep the automatic match') : null,
          h('label', null, 'Mode ', select([['one', 'One (first available)'], ['all', 'All available'], ['none', 'Leave empty']], f.mode || 'one', { onchange: (e) => { f.mode = e.target.value; touch(); } })),
          h('label', null, 'Additional staff ', num(f.extra || 0, (v) => { f.extra = v || 0; }, { min: 0, max: 5 }))),
        Array.isArray(f.rota) ? rotaEditor(f, label) : null);
    }));
}

/** a different designated person for each rota (roster period), e.g. the sterile store nurse */
function rotaEditor(f, label) {
  const periods = [...(state.periods || [])].sort((a, b) => b.start.localeCompare(a.start));
  const entry = (p) => f.rota.find((r) => r.from === p.start && r.to === p.end);
  const defaultNames = ((f.resolved || []).filter((r) => r.staffId).map((r) => r.fullName).join(', ')) || (f.staffIds || []).map(label).join(', ') || 'none';
  return h('div', { class: 'rota' },
    h('h5', null, 'Per rota'),
    h('p', { class: 'hint' }, `Choose the person for each rota (roster period). A rota left empty uses the default above (${defaultNames}). Changes apply from the next save; days already saved keep their sheet until regenerated.`),
    periods.length ? h('table', { class: 'grid compact' }, h('tbody', null, periods.map((p) => {
      const e = entry(p);
      const input = h('input', { list: 'staff-list', placeholder: 'Staff ID', class: 'mid', 'aria-label': `Staff for ${p.start} to ${p.end}` });
      return h('tr', null,
        h('td', null, `${p.start} → ${p.end}`),
        h('td', null, e && e.staffIds.length ? e.staffIds.map((id, i) => h('span', { class: 'tag' }, label(id), h('button', { class: 'icon', 'aria-label': 'Remove', onclick: () => { e.staffIds.splice(i, 1); if (!e.staffIds.length) f.rota = f.rota.filter((x) => x !== e); touch(); draw(); } }, '×'))) : h('span', { class: 'hint' }, 'default')),
        h('td', null, h('div', { class: 'inline' }, input, h('button', {
          onclick: () => {
            const id = input.value.trim();
            if (!staff.some((x) => x.staffId === id)) { toast('Unknown staff ID.', 'error'); return; }
            let target = entry(p);
            if (!target) { target = { from: p.start, to: p.end, staffIds: [] }; f.rota.push(target); }
            if (!target.staffIds.includes(id)) target.staffIds.push(id);
            touch(); draw();
          },
        }, 'Set'))));
    }))) : h('p', { class: 'hint' }, 'No confirmed rosters yet.'));
}

function orderlies() {
  cfg.orderlyPosts = cfg.orderlyPosts || [];
  const input = h('input', { placeholder: 'Post name, e.g. Main OT corridor' });
  cfg.orderlyUnits = cfg.orderlyUnits || { motCodes: [], mainHints: [], mainStaffIds: [] };
  const ou = cfg.orderlyUnits;
  const list = (v) => String(v).split(',').map((x) => x.trim()).filter(Boolean);
  return section('Medical orderlies', 'Which orderlies work in minor OT (they are listed and counted with minor OT), and optional places orderlies can be assigned to on the daily sheet.',
    h('div', { class: 'form-grid' },
      h('label', null, 'Duty codes of orderlies who work in minor OT', text((ou.motCodes || []).join(', '), (v) => { ou.motCodes = list(v); }, { placeholder: 'e.g. D' })),
      h('label', null, 'Except these orderlies, who work in main OT (names or staff IDs)', text([...(ou.mainHints || []), ...(ou.mainStaffIds || [])].join(', '), (v) => {
        const items = list(v);
        ou.mainStaffIds = items.filter((x) => /^\d+$/.test(x));
        ou.mainHints = items.filter((x) => !/^\d+$/.test(x));
      }, { placeholder: 'e.g. Hanan' }))),
    h('div', { class: 'chips wrap' }, (ou.resolved || []).map((r) => (r.staffId
      ? h('span', { class: 'tag auto' }, `${r.fullName} (${r.staffId}) · main OT`)
      : h('span', { class: 'tag warn' }, `"${r.hint}": ${r.matches ? `${r.matches} orderlies match — enter the staff ID` : 'no orderly with this name'}`)))),
    h('h4', null, 'Posts'),
    h('div', { class: 'chips wrap' }, cfg.orderlyPosts.length ? cfg.orderlyPosts.map((p, i) => h('span', { class: 'tag' }, p, h('button', { class: 'icon', 'aria-label': 'Remove', onclick: () => { cfg.orderlyPosts.splice(i, 1); touch(); draw(); } }, '×'))) : h('span', { class: 'hint' }, 'No posts defined.')),
    h('div', { class: 'inline' }, input, h('button', { onclick: () => { if (!input.value.trim()) return; cfg.orderlyPosts.push(input.value.trim()); touch(); draw(); } }, 'Add post')));
}

function groupRules() {
  cfg.groupRules = cfg.groupRules || [];
  return section('Roster group labels → staff category', 'The label printed above each "Total of …" block in the roster PDF decides the staff category of the rows above it. Rules are tried in order (text match, case-insensitive). Used for new uploads.',
    h('table', { class: 'grid compact' }, h('thead', null, h('tr', null, h('th', null, 'Label contains (pattern)'), h('th', null, 'Category'), h('th', null, ''))),
      h('tbody', null, cfg.groupRules.map((r, i) => h('tr', null,
        h('td', null, text(r.pattern, (v) => { r.pattern = v; }, { class: 'mid' })),
        h('td', null, select(CATS, r.category, { onchange: (e) => { r.category = e.target.value; touch(); } })),
        h('td', null, h('button', { class: 'link danger', onclick: () => { cfg.groupRules.splice(i, 1); touch(); draw(); } }, 'Remove')))))),
    h('button', { onclick: () => { cfg.groupRules.push({ pattern: '', category: 'unknown' }); touch(); draw(); } }, '+ Add rule'));
}
