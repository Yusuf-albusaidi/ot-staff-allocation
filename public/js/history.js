// Allocations by date (drafts and published).
import { h, clear, spinner, fmtDate, fmtTime, addDays } from './ui.js';
import { get } from './api.js';
import { state, can } from './app.js';

export async function render(main) {
  const to = h('input', { type: 'date', value: addDays(state.today, 30) });
  const from = h('input', { type: 'date', value: addDays(state.today, -60) });
  const box = h('div');
  const load = async () => {
    clear(box, spinner());
    const { allocations } = await get(`/api/allocations?from=${from.value}&to=${to.value}`);
    clear(box, h('table', { class: 'grid' },
      h('thead', null, h('tr', null, ['Date', 'Status', 'Version', 'Last saved', 'Published', ''].map((t) => h('th', null, t)))),
      h('tbody', null, allocations.length ? allocations.map((a) => h('tr', null,
        h('td', null, fmtDate(a.date)), h('td', null, h('span', { class: `badge ${a.status === 'final' ? 'ok' : 'draft'}` }, a.status === 'final' ? 'Published' : 'Draft')),
        h('td', null, a.version), h('td', null, `${a.updatedBy || ''} · ${fmtTime(a.updatedAt)}`),
        h('td', null, a.publishedAt ? `${a.publishedBy} · ${fmtTime(a.publishedAt)}` : '—'),
        h('td', null, h('a', { href: `#/day/${a.date}` }, 'Open')))) : h('tr', null, h('td', { colspan: 6 }, 'No allocations in this range.')))));
  };
  from.addEventListener('change', load);
  to.addEventListener('change', load);
  clear(main, h('div', { class: 'page' },
    h('h2', null, can('view_drafts') ? 'Allocation history' : 'Published allocations'),
    h('div', { class: 'filters' }, h('label', null, 'From ', from), h('label', null, 'To ', to)),
    box));
  load();
}
