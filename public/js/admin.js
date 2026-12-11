// Users, audit trail and backups (administrators).
import { h, clear, toast, modal, spinner, select, fmtTime } from './ui.js';
import { get, post, put } from './api.js';
import { roleLabel } from './app.js';

const ROLES = [['admin', 'Administrator'], ['team_leader', 'Team leader'], ['viewer', 'Read-only']];
let root;

export async function render(main) {
  root = main;
  clear(main, spinner());
  const [{ users }, { entries }, { backups }] = await Promise.all([get('/api/users'), get('/api/audit?limit=200'), get('/api/backups')]);
  clear(main, h('div', { class: 'page' },
    window.OT_WEB ? webDataSection() : null,
    window.OT_WEB ? null : h('section', { class: 'panel' },
      h('div', { class: 'row-between' }, h('h3', null, 'User accounts'), h('button', { class: 'primary', onclick: () => editUser(null) }, 'Add user')),
      h('p', { class: 'hint' }, 'Administrators: full access. Team leaders: upload rosters, generate, edit, save and publish allocations. Read-only: view and print published allocations.'),
      h('table', { class: 'grid' }, h('thead', null, h('tr', null, ['Username', 'Name', 'Role', 'Status', 'Created', ''].map((t) => h('th', null, t)))),
        h('tbody', null, users.map((u) => h('tr', null, h('td', null, u.username), h('td', null, u.displayName), h('td', null, roleLabel(u.role)), h('td', null, u.active ? 'Active' : 'Disabled'), h('td', null, fmtTime(u.createdAt)),
          h('td', null, h('button', { class: 'link', onclick: () => editUser(u) }, 'Edit'))))))),
    window.OT_WEB ? null : h('section', { class: 'panel' },
      h('div', { class: 'row-between' }, h('h3', null, 'Backups'), h('button', { onclick: async () => { const r = await post('/api/backups'); toast(`Backup ${r.backup} created.`, 'ok'); render(root); } }, 'Back up now')),
      h('p', { class: 'hint' }, 'The database is backed up automatically at start-up and every 24 hours (newest 30 kept). Restore on the server with: npm run cli -- restore <file> (stop the server first). Keep a copy of the data folder off this machine as well.'),
      backups.length ? h('ul', { class: 'plain' }, backups.slice(0, 10).map((b) => h('li', null, `${b.file} · ${(b.size / 1024).toFixed(0)} KB`))) : h('p', null, 'No backups yet.')),
    auditSection(entries)));
}

/** website edition: the data lives in this browser only */
function webDataSection() {
  const W = window.OT_WEB;
  const file = h('input', { type: 'file', accept: '.zip,.db', class: 'hidden-file', onchange: async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    if (!confirm(`Replace all data in this browser with "${f.name}"?`)) return;
    try { await W.restore(f); } catch (ex) { toast(ex.message, 'error'); }
  } });
  return h('section', { class: 'panel' },
    h('h3', null, 'Data in this browser'),
    h('p', { class: 'hint' }, 'This website edition keeps everything (rosters, staff directory, settings, allocations) in this browser on this computer. Nothing is sent to any server. Another computer or browser has its own, separate data: download it here and restore it there to move it. The download can also be unzipped into the hospital server\'s data folder.'),
    h('div', { class: 'inline' },
      h('button', { class: 'primary', onclick: () => W.download() }, 'Download data'),
      h('button', { onclick: () => file.click() }, 'Restore data…'), file,
      h('button', { class: 'link danger', onclick: () => { if (confirm('Delete all data kept in this browser? Download it first if you need it.')) W.erase(); } }, 'Delete all data')));
}

function auditSection(entries) {
  const q = h('input', { type: 'search', placeholder: 'Filter: action, date, user or ID' });
  const body = h('tbody');
  const draw = (list) => clear(body, list.map((e) => h('tr', null, h('td', null, fmtTime(e.at)), h('td', null, e.username || '—'), h('td', null, e.action), h('td', null, e.entityId || ''), h('td', { class: 'detail' }, describe(e)))));
  q.addEventListener('change', async () => { const r = await get(`/api/audit?limit=500&q=${encodeURIComponent(q.value)}`); draw(r.entries); });
  draw(entries);
  return h('section', { class: 'panel' }, h('h3', null, 'Audit trail'), h('p', { class: 'hint' }, 'Who changed what and when. Allocation entries list the staff moved.'), q,
    h('div', { class: 'table-wrap' }, h('table', { class: 'grid compact' }, h('thead', null, h('tr', null, ['When', 'User', 'Action', 'Item', 'Detail'].map((t) => h('th', null, t)))), body)));
}

function describe(e) {
  const d = e.detail;
  if (!d) return '';
  if (e.action.startsWith('allocation.') && d.changes) {
    if (Array.isArray(d.changes)) return `v${d.version} · ${d.changes.length} change(s)${d.changes.length ? `: ${d.changes.slice(0, 6).map((c) => `${c.staffId} ${c.from || '—'} → ${c.to || '—'}`).join('; ')}${d.changes.length > 6 ? '…' : ''}` : ''}`;
    // grouped record: staff moves, duty changes, room changes, acknowledged checks
    const c = d.changes;
    const n = (x) => (Array.isArray(x) ? x.length : (x && x.count) || 0);
    const parts = [[n(c.moves), 'staff move(s)'], [n(c.duties), 'duty change(s)'], [n(c.rooms), 'room change(s)'], [n(c.acknowledged), 'check(s) acknowledged']].filter(([k]) => k).map(([k, t]) => `${k} ${t}`);
    if (c.layout) parts.push(`layout ${c.layout.from} → ${c.layout.to}`);
    const moves = Array.isArray(c.moves) ? c.moves.filter((m) => m.from !== undefined).slice(0, 4).map((m) => `${m.staffId} ${m.from || '—'} → ${m.to || '—'}`) : [];
    return `v${d.version} · ${parts.join(', ') || 'no changes'}${moves.length ? ` (${moves.join('; ')}${n(c.moves) > moves.length ? '…' : ''})` : ''}`;
  }
  if (e.action === 'staff.update' && d.before && d.after) {
    return Object.keys(d.after).filter((k) => k !== 'updatedAt' && JSON.stringify(d.before[k]) !== JSON.stringify(d.after[k])).map((k) => `${k}: ${d.before[k] ?? '—'} → ${d.after[k] ?? '—'}`).join('; ');
  }
  return JSON.stringify(d).slice(0, 200);
}

function editUser(u) {
  const isNew = !u;
  const f = {
    username: h('input', { value: u ? u.username : '', disabled: !isNew, autocomplete: 'off' }),
    displayName: h('input', { value: u ? u.displayName : '' }),
    role: select(ROLES, u ? u.role : 'team_leader'),
    active: h('input', { type: 'checkbox', checked: u ? u.active : true }),
    password: h('input', { type: 'password', autocomplete: 'new-password', placeholder: isNew ? '10+ characters' : 'leave empty to keep' }),
  };
  modal(isNew ? 'Add user' : `Edit ${u.username}`, [
    h('div', { class: 'form-grid' }, h('label', null, 'Username', f.username), h('label', null, 'Name', f.displayName), h('label', null, 'Role', f.role), h('label', null, isNew ? 'Password' : 'New password', f.password)),
    isNew ? null : h('label', { class: 'check' }, f.active, ' Active (disabling signs the user out)'),
  ], {
    actions: [{ label: 'Cancel' }, {
      label: 'Save', class: 'primary', keepOpen: true,
      onClick: async (e, close) => {
        try {
          if (isNew) await post('/api/users', { username: f.username.value, displayName: f.displayName.value, role: f.role.value, password: f.password.value });
          else await put(`/api/users/${u.id}`, { displayName: f.displayName.value, role: f.role.value, active: f.active.checked, ...(f.password.value ? { password: f.password.value } : {}) });
          toast('Saved.', 'ok');
          close();
          render(root);
        } catch (ex) {
          toast(ex.message, 'error');
        }
      },
    }],
  });
}
