// Small DOM helpers (no framework). Text is always set with textContent, so
// staff names can never inject markup.

export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') {
      for (const [p, val] of Object.entries(v)) {
        if (val === undefined || val === null) continue;
        if (p.startsWith('--')) el.style.setProperty(p, val);
        else el.style[p] = val;
      }
    }
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (v === true) el.setAttribute(k, '');
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, String(v));
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function clear(el, ...children) {
  el.replaceChildren();
  append(el, children);
  return el;
}

let toastBox;
export function toast(message, kind = 'info', ms = 3500) {
  if (!toastBox) {
    toastBox = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });
    document.body.append(toastBox);
  }
  const t = h('div', { class: `toast ${kind}` }, message);
  while (toastBox.children.length >= 3) toastBox.firstChild.remove();
  toastBox.append(t);
  setTimeout(() => t.remove(), ms);
}

/** Modal dialog. Returns { el, close, body }. */
export function modal(title, content, { actions = [], wide = false, onClose } = {}) {
  const dlg = h('dialog', { class: `modal${wide ? ' wide' : ''}` });
  const close = (v) => {
    dlg.close();
    dlg.remove();
    if (onClose) onClose(v);
  };
  const body = h('div', { class: 'modal-body' }, content);
  dlg.append(
    h('div', { class: 'modal-head' }, h('h2', null, title), h('button', { class: 'icon', 'aria-label': 'Close', onclick: () => close() }, '×')),
    body,
    actions.length ? h('div', { class: 'modal-actions' }, actions.map((a) => h('button', { class: a.class || '', disabled: a.disabled, onclick: async (e) => { const r = await a.onClick?.(e, close); if (r !== false && !a.keepOpen) close(r); } }, a.label))) : null,
  );
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  document.body.append(dlg);
  dlg.showModal();
  return { el: dlg, close, body };
}

export function confirmDialog(title, message, { danger = false, okLabel = 'Confirm' } = {}) {
  return new Promise((resolve) => {
    modal(title, typeof message === 'string' ? h('p', null, message) : h('div', null, message), {
      onClose: (v) => resolve(v === true),
      actions: [
        { label: 'Cancel', onClick: () => undefined },
        { label: okLabel, class: danger ? 'danger' : 'primary', onClick: () => true },
      ],
    });
  });
}

export function spinner(text = 'Loading…') {
  return h('div', { class: 'loading' }, h('span', { class: 'spin', 'aria-hidden': 'true' }), text);
}

export function fmtDate(iso, opts = { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' }) {
  if (!iso) return '';
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', ...opts });
}

export function fmtTime(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
}

export function addDays(iso, n) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function download(blob, name) {
  const a = h('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

export function select(options, value, attrs = {}) {
  return h('select', attrs, options.map((o) => {
    const [v, label] = Array.isArray(o) ? o : [o, o];
    return h('option', { value: v, selected: String(v) === String(value ?? '') }, label);
  }));
}
