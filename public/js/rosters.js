// Roster import: upload one or more PDFs, review what was read, confirm.
import { h, clear, toast, confirmDialog, spinner, fmtDate, fmtTime, download, select } from './ui.js';
import { get, post, api } from './api.js';
import { state, can, go, refreshPeriods } from './app.js';

const CAT_OPTIONS = [['ot_nurse', 'OT nurse (scrub)'], ['ot_admin', 'OT management / admin'], ['anaesthesia', 'Anaesthesia / Recovery'], ['mot', 'MOT – Endoscopy'], ['orderly', 'Medical orderly'], ['unknown', 'Unknown']];
const STATUS = { preview: 'Awaiting confirmation', confirmed: 'Confirmed', superseded: 'Replaced by a newer upload', withdrawn: 'Withdrawn', discarded: 'Discarded' };
let root;

export async function render(main, [id]) {
  root = main;
  clear(main, spinner());
  if (id) return renderPreview(Number(id));
  const { rosters } = await get('/api/rosters');
  const input = h('input', { type: 'file', accept: 'application/pdf,.pdf', multiple: true, id: 'pdf-input', class: 'visually-hidden' });
  const progress = h('div', { class: 'upload-progress' });
  const drop = h('label', { class: 'dropzone', for: 'pdf-input' },
    h('strong', null, 'Upload duty roster PDF(s)'),
    h('span', null, 'Drop files here or click to choose. OT, anaesthesia, recovery, endoscopy and medical orderly rosters are all accepted. Nothing is saved until you confirm the preview.'),
    input);
  const handle = async (files) => {
    const list = [...files].filter((f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf');
    if (!list.length) return toast('Choose PDF files.', 'error');
    let last = null;
    for (const f of list) {
      clear(progress, spinner(`Reading ${f.name}…`));
      try {
        const res = await api('POST', '/api/rosters', f, { headers: { 'Content-Type': 'application/pdf', 'X-File-Name': encodeURIComponent(f.name) } });
        if (res.duplicate) toast(res.message, 'info', 6000);
        else last = res.roster.id;
      } catch (e) {
        toast(`${f.name}: ${e.message}`, 'error', 7000);
      }
    }
    clear(progress);
    if (last && list.length === 1) go(`#/rosters/${last}`);
    else render(root, []);
  };
  input.addEventListener('change', () => handle(input.files));
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); handle(e.dataTransfer.files); });

  clear(main, h('div', { class: 'page' },
    h('h2', null, 'Duty rosters'),
    drop, progress,
    h('table', { class: 'grid' },
      h('thead', null, h('tr', null, ['#', 'Roster', 'Period', 'Staff', 'Status', 'Uploaded', ''].map((t) => h('th', null, t)))),
      h('tbody', null, rosters.length ? rosters.map((r) => h('tr', { class: r.status === 'preview' ? 'highlight' : '' },
        h('td', null, r.id), h('td', null, r.title || '—', h('small', { class: 'block' }, r.fileName || '')),
        h('td', null, r.periodStart ? `${fmtDate(r.periodStart)} – ${fmtDate(r.periodEnd)}` : '—'),
        h('td', null, r.staffCount), h('td', null, h('span', { class: `badge ${r.status}` }, STATUS[r.status] || r.status)),
        h('td', null, `${r.uploadedBy || ''} · ${fmtTime(r.uploadedAt)}`),
        h('td', null, h('a', { href: `#/rosters/${r.id}` }, r.status === 'preview' ? 'Review & confirm' : 'Open')))) : h('tr', null, h('td', { colspan: 7 }, 'No rosters uploaded yet.'))))));
}

async function renderPreview(id) {
  const { roster } = await get(`/api/rosters/${id}`);
  const p = roster.parse;
  const groupCats = {};
  const exclude = new Set();
  const errors = p.issues.filter((i) => i.level === 'error');
  const warnings = p.issues.filter((i) => i.level === 'warning');
  const isPreview = roster.status === 'preview';
  const newStaff = p.staff.filter((s) => !s.known);
  const filter = select([['all', 'All staff'], ['flagged', 'Flagged only'], ['new', 'New staff only']], 'flagged', { 'aria-label': 'Filter' });
  const tableBox = h('div', { class: 'roster-grid-wrap' });

  const groups = h('table', { class: 'grid' },
    h('thead', null, h('tr', null, ['Group (label in PDF)', 'First heading', 'Pages', 'Staff', 'Totals check', 'Category'].map((t) => h('th', null, t)))),
    h('tbody', null, p.groups.filter((g) => !g.summary).map((g) => {
      const sel = select(CAT_OPTIONS, g.category, { disabled: !isPreview, onchange: (e) => { groupCats[g.index] = e.target.value; } });
      if (g.category === 'unknown') sel.classList.add('needs');
      const v = g.verification;
      return h('tr', null,
        h('td', null, g.label || h('em', null, 'no totals block')), h('td', null, g.heading || '—'), h('td', null, g.pages.join(', ')), h('td', null, g.staffCount),
        h('td', null, !g.hasTotals ? h('span', { class: 'badge warning' }, 'no printed totals') : v.mismatches.length ? h('span', { class: 'badge critical' }, `${v.mismatches.length} differences`) : h('span', { class: 'badge ok' }, `✓ ${v.checked} cells match${v.explained.length ? ` (${v.explained.length} via unknown codes)` : ''}`)),
        h('td', null, sel));
    })));

  const drawTable = () => {
    const mode = filter.value;
    const rows = p.staff.filter((s) => mode === 'all' || (mode === 'new' ? !s.known : s.flags.length || !s.known));
    clear(tableBox, h('table', { class: 'grid roster-grid' },
      h('thead', null, h('tr', null, h('th', null, 'ID'), h('th', null, 'Name'), h('th', null, 'Department'), h('th', null, 'Group'),
        p.dates.map((d) => h('th', { class: 'd', title: d }, d.slice(8), h('small', null, fmtDate(d, { weekday: 'narrow' })))),
        h('th', null, 'Notes'), isPreview ? h('th', null, 'Import') : null)),
      h('tbody', null, rows.length ? rows.map((s) => {
        const cb = h('input', { type: 'checkbox', checked: !exclude.has(s.staffId), 'aria-label': `Import ${s.fullName}`, onchange: (e) => (e.target.checked ? exclude.delete(s.staffId) : exclude.add(s.staffId)) });
        const unknown = new Set(s.unknownCodes.map((u) => u.date));
        return h('tr', { class: s.flags.length ? 'flagged' : '' },
          h('td', null, s.staffId), h('td', null, s.fullName, s.known ? null : h('span', { class: 'badge new' }, 'new')),
          h('td', null, s.department || '—', s.departmentUncertain ? h('span', { class: 'badge warning', title: 'Department uncertain' }, '?') : null),
          h('td', null, s.groupLabel || '—'),
          p.dates.map((d) => h('td', { class: `c code-${(s.duties[d] || '').replace('/', 'off') || 'empty'}${unknown.has(d) ? ' unknown' : ''}` }, s.duties[d] || '')),
          h('td', { class: 'notes' }, s.flags.join(' ')),
          isPreview ? h('td', null, cb) : null);
      }) : h('tr', null, h('td', { colspan: p.dates.length + 6 }, 'Nothing to show for this filter.')))));
  };
  filter.addEventListener('change', drawTable);
  drawTable();

  const confirmBtn = h('button', { class: 'primary', disabled: !p.ok }, 'Confirm and save roster');
  confirmBtn.addEventListener('click', async () => {
    const unknownGroups = p.groups.filter((g) => !g.summary && g.staffCount && (groupCats[g.index] || g.category) === 'unknown');
    const msg = [
      `${p.staff.length - exclude.size} staff and their duties for ${fmtDate(p.periodStart)} – ${fmtDate(p.periodEnd)} will be saved.`,
      newStaff.length ? ` ${newStaff.filter((s) => !exclude.has(s.staffId)).length} new staff will be added to the directory as "to verify".` : '',
      roster.replaces.length ? ` This replaces the earlier upload #${roster.replaces.map((r) => r.id).join(', #')} of the same roster.` : '',
      unknownGroups.length ? ` ${unknownGroups.reduce((n, g) => n + g.staffCount, 0)} staff have no category yet and will need one in the Staff Directory.` : '',
    ].join('');
    if (!(await confirmDialog('Confirm roster', msg, { okLabel: 'Confirm' }))) return;
    confirmBtn.disabled = true;
    try {
      const { result } = await post(`/api/rosters/${id}/confirm`, { groupCategories: groupCats, excludeStaff: [...exclude] });
      toast(`Roster saved: ${result.duties} duty entries, ${result.newStaff.length} new staff.`, 'ok', 6000);
      await refreshPeriods();
      go('#/rosters');
    } catch (e) {
      toast(e.message, 'error', 7000);
      confirmBtn.disabled = false;
    }
  });
  const discardBtn = h('button', { class: 'danger' }, 'Discard upload');
  discardBtn.addEventListener('click', async () => {
    if (!(await confirmDialog('Discard upload', 'Discard this upload? Nothing from it has been saved to the allocation data.', { danger: true, okLabel: 'Discard' }))) return;
    await post(`/api/rosters/${id}/discard`);
    go('#/rosters');
  });
  const withdrawBtn = h('button', { class: 'danger' }, 'Withdraw roster');
  withdrawBtn.addEventListener('click', async () => {
    if (!(await confirmDialog('Withdraw roster', 'Withdraw this confirmed roster? Its duties will no longer be used for allocations. Saved allocations are not changed.', { danger: true, okLabel: 'Withdraw' }))) return;
    await post(`/api/rosters/${id}/withdraw`);
    await refreshPeriods();
    go('#/rosters');
  });
  const openPdf = h('button', null, 'Open original PDF');
  openPdf.addEventListener('click', async () => {
    const res = await api('GET', `/api/rosters/${id}/file`, undefined, { raw: true });
    download(await res.blob(), roster.fileName || 'roster.pdf');
  });

  clear(root, h('div', { class: 'page' },
    h('p', null, h('a', { href: '#/rosters' }, '← All rosters')),
    h('h2', null, roster.title || 'Roster', ' ', h('span', { class: `badge ${roster.status}` }, STATUS[roster.status])),
    h('div', { class: 'facts' },
      fact('Period (read from the PDF)', p.periodStart ? `${fmtDate(p.periodStart)} – ${fmtDate(p.periodEnd)} (${p.dates.length} days)` : 'not found'),
      fact('File', `${roster.fileName || ''} · ${p.pageCount} pages`),
      fact('Staff read', `${p.staff.length} (${newStaff.length} new)`),
      fact('Totals verification', `${p.verification.totalsChecked} printed totals compared · ${p.verification.totalsMismatched} differences`),
      fact('Uploaded', `${roster.uploadedBy} · ${fmtTime(roster.uploadedAt)}`),
      roster.confirmedAt ? fact('Confirmed', `${roster.confirmedBy} · ${fmtTime(roster.confirmedAt)}`) : null),
    roster.replaces.length ? h('div', { class: 'banner info' }, `Confirming will replace upload #${roster.replaces.map((r) => r.id).join(', #')} (same roster title, overlapping period).`) : null,
    errors.length ? h('div', { class: 'banner error' }, h('b', null, 'This file cannot be confirmed:'), h('ul', null, errors.map((i) => h('li', null, i.message)))) : null,
    warnings.length ? h('details', { class: 'banner warn', open: true }, h('summary', null, `${warnings.length} item(s) to review — nothing has been guessed`), h('ul', null, warnings.map((i) => h('li', null, i.message)))) : null,
    h('h3', null, 'Staff groups'), groups,
    h('div', { class: 'row-between' }, h('h3', null, 'Extracted duties'), filter),
    h('p', { class: 'hint' }, 'Compare these rows with the PDF. Codes are case-sensitive (D = 7 h day, d = 12 h day). Cells marked in red use an unknown code and are not allocated until corrected on the daily page.'),
    tableBox,
    h('div', { class: 'actions-bar' },
      openPdf,
      isPreview && can('confirm_roster') ? confirmBtn : null,
      isPreview ? discardBtn : null,
      roster.status === 'confirmed' && can('manage_settings') ? withdrawBtn : null,
      roster.status === 'confirmed' ? h('button', { onclick: () => go(`#/day/${state.tomorrow >= p.periodStart && state.tomorrow <= p.periodEnd ? state.tomorrow : p.periodStart}`) }, 'Go to daily allocation') : null)));
}

function fact(label, value) {
  return h('div', { class: 'fact' }, h('span', null, label), h('b', null, value));
}
