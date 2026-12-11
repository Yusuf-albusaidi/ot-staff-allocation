// Staff directory.
import { h, clear, toast, modal, spinner, select } from './ui.js';
import { get, put, post } from './api.js';
import { can } from './app.js';
import { inOrientation } from '/shared/day.js';

const CATS = [['ot_nurse', 'OT nurse (scrub)'], ['ot_admin', 'OT management / admin'], ['anaesthesia', 'Anaesthesia / Recovery'], ['mot', 'MOT – Endoscopy'], ['orderly', 'Medical orderly'], ['unknown', 'Unknown']];
const catLabel = Object.fromEntries(CATS);
let root;
let staff = [];
let threshold = null;
let oriMonths = 3;
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const oriNow = (s) => inOrientation(s.orientationStart, today(), oriMonths);

export async function render(main) {
  root = main;
  clear(main, spinner());
  const [s, cfg] = await Promise.all([get('/api/staff'), get('/api/settings')]);
  staff = s.staff;
  threshold = Number(cfg.settings.seniority.thresholdId) || null;
  oriMonths = Number(cfg.settings.orientationMonths) || 3;
  draw();
}

const seniorOf = (s) => (s.seniority ? s.seniority === 'senior' : threshold ? Number(s.staffId) < threshold : false);

function draw() {
  const q = h('input', { type: 'search', placeholder: 'Search name or ID', 'aria-label': 'Search' });
  const cat = select([['', 'All categories'], ...CATS], '', { 'aria-label': 'Category' });
  const specialties = [...new Set(staff.map((s) => s.specialty).filter(Boolean))].sort();
  const spec = select([['', 'All specialties'], ...specialties], '', { 'aria-label': 'Specialty' });
  const only = select([['', 'Active'], ['verify', 'To verify'], ['orientation', 'In orientation *'], ['inactive', 'Inactive'], ['all', 'All']], '', { 'aria-label': 'Status' });
  const body = h('tbody');
  const count = h('span', { class: 'hint' });
  const refresh = () => {
    const term = q.value.trim().toLowerCase();
    const rows = staff.filter((s) => (!term || s.fullName.toLowerCase().includes(term) || s.staffId.includes(term))
      && (!cat.value || s.category === cat.value) && (!spec.value || s.specialty === spec.value)
      && (only.value === 'all' || (only.value === 'verify' ? !s.verified : only.value === 'orientation' ? oriNow(s) : only.value === 'inactive' ? !s.active : s.active)));
    count.textContent = `${rows.length} of ${staff.length}`;
    clear(body, rows.map((s) => h('tr', { class: s.verified ? '' : 'highlight' },
      h('td', null, s.staffId), h('td', null, s.fullName, oriNow(s) ? h('b', { class: 'ori', title: `In orientation since ${s.orientationStart}` }, ' *') : null), h('td', null, s.displayName || ''),
      h('td', null, catLabel[s.category] || s.category), h('td', null, s.specialty || '—'),
      h('td', null, seniorOf(s) ? 'Senior' : 'Junior', s.seniority ? h('small', null, ' (set)') : null),
      h('td', null, s.active ? 'Active' : 'Inactive'), h('td', null, s.verified ? '✓' : h('span', { class: 'badge new' }, 'verify')),
      h('td', null, can('manage_staff') ? h('button', { class: 'link', onclick: () => edit(s) }, 'Edit') : null))));
  };
  [q, cat, spec, only].forEach((el) => el.addEventListener('input', refresh));
  refresh();
  clear(root, h('div', { class: 'page' },
    h('div', { class: 'row-between' }, h('h2', null, 'Staff directory'), can('manage_staff') ? h('button', { class: 'primary', onclick: () => edit(null) }, 'Add staff') : null),
    h('p', { class: 'hint' }, `Staff ID is the unique identifier. Seniority: IDs below ${threshold || '—'} are senior unless set by hand (threshold in Settings). Newly detected staff are marked "verify".`),
    h('div', { class: 'filters' }, q, cat, spec, only, count),
    h('div', { class: 'table-wrap' }, h('table', { class: 'grid' },
      h('thead', null, h('tr', null, ['ID', 'Full name', 'Display name', 'Category', 'Specialty', 'Seniority', 'Status', 'Verified', ''].map((t) => h('th', null, t)))),
      body))));
}

function edit(s) {
  const isNew = !s;
  s = s || { staffId: '', fullName: '', category: 'ot_nurse', active: true, verified: true };
  const specialties = [...new Set(staff.map((x) => x.specialty).filter(Boolean))].sort();
  const f = {
    staffId: h('input', { value: s.staffId, disabled: !isNew, required: true }),
    fullName: h('input', { value: s.fullName, required: true }),
    displayName: h('input', { value: s.displayName || '', placeholder: 'automatic (first name)' }),
    category: select(CATS, s.category),
    specialty: h('input', { value: s.specialty || '', list: 'spec-list' }),
    seniority: select([['', 'Automatic (by staff ID)'], ['senior', 'Senior'], ['junior', 'Junior']], s.seniority || ''),
    active: h('input', { type: 'checkbox', checked: s.active }),
    verified: h('input', { type: 'checkbox', checked: s.verified }),
    notes: h('textarea', { rows: 2 }, s.notes || ''),
    orientationStart: h('input', { type: 'date', value: s.orientationStart || '' }),
  };
  modal(isNew ? 'Add staff' : `${s.fullName} (${s.staffId})`, [
    h('datalist', { id: 'spec-list' }, specialties.map((x) => h('option', { value: x }))),
    h('div', { class: 'form-grid' },
      h('label', null, 'Staff ID', f.staffId), h('label', null, 'Full name', f.fullName),
      h('label', null, 'Display name', f.displayName), h('label', null, 'Category', f.category),
      h('label', null, 'Specialty / department', f.specialty), h('label', null, 'Seniority', f.seniority)),
    s.rosterDepartment ? h('p', { class: 'hint' }, `Department in the latest roster: ${s.rosterDepartment}`) : null,
    h('label', { class: 'check' }, f.active, ' Active'),
    h('label', { class: 'check' }, f.verified, ' Verified'),
    h('div', { class: 'form-grid' },
      h('label', null, 'Orientation start (new to OT)', f.orientationStart),
      h('p', { class: 'hint' }, `New staff are shown with * next to their name on the sheet for ${oriMonths} months from this date. Leave empty for staff not in orientation.`)),
    h('label', null, 'Notes', f.notes),
  ], {
    actions: [{ label: 'Cancel' }, {
      label: 'Save', class: 'primary', keepOpen: true,
      onClick: async (e, close) => {
        const body = { fullName: f.fullName.value, displayName: f.displayName.value, category: f.category.value, specialty: f.specialty.value, seniority: f.seniority.value || null, active: f.active.checked, verified: f.verified.checked, notes: f.notes.value, orientationStart: f.orientationStart.value || null };
        try {
          const res = isNew ? await post('/api/staff', { staffId: f.staffId.value.trim(), ...body }) : await put(`/api/staff/${encodeURIComponent(s.staffId)}`, body);
          const i = staff.findIndex((x) => x.staffId === res.staff.staffId);
          if (i >= 0) staff[i] = res.staff;
          else staff.push(res.staff);
          toast('Saved.', 'ok');
          close();
          draw();
        } catch (ex) {
          toast(ex.message, 'error');
        }
      },
    }],
  });
}
