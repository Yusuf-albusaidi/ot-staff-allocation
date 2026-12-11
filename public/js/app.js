import { h, clear, toast, modal } from './ui.js';
import { get, post, ApiError } from './api.js';

export const state = { user: null, permissions: [], today: null, tomorrow: null, periods: [], categories: {} };
export const can = (p) => state.permissions.includes(p);

const views = {
  day: () => import('./day.js'),
  rosters: () => import('./rosters.js'),
  staff: () => import('./staff.js'),
  settings: () => import('./settings.js'),
  history: () => import('./history.js'),
  admin: () => import('./admin.js'),
};

const main = document.getElementById('main');
const nav = document.getElementById('nav');
const userBox = document.getElementById('user');
let leaveGuard = null; // function returning a message when there are unsaved changes

export function setLeaveGuard(fn) {
  leaveGuard = fn;
}
window.addEventListener('beforeunload', (e) => {
  if (leaveGuard && leaveGuard()) {
    e.preventDefault();
    e.returnValue = '';
  }
});

export function go(hash) {
  if (location.hash === hash) route();
  else location.hash = hash;
}

async function bootstrap() {
  const b = await get('/api/bootstrap');
  Object.assign(state, b);
  renderChrome();
  if (!state.user) return renderLogin(b.needsSetup);
  route();
}

function renderChrome() {
  const links = [];
  if (state.user) {
    links.push(['#/day', 'Daily allocation', 'view']);
    links.push(['#/history', 'History', 'view']);
    links.push(['#/rosters', 'Rosters', 'upload_roster']);
    links.push(['#/staff', 'Staff', 'view_staff']);
    links.push(['#/settings', 'Settings', 'manage_settings']);
    // the website edition keeps its data in this browser: no accounts, a data page instead
    links.push(['#/admin', window.OT_WEB ? 'Data & audit' : 'Users & audit', 'manage_users']);
  }
  clear(nav, links.filter(([, , p]) => can(p)).map(([href, label]) => h('a', { href, class: location.hash.startsWith(href) ? 'active' : '' }, label)));
  clear(userBox, state.user
    ? [
      h('span', { class: 'who', title: `Role: ${state.user.role.replace('_', ' ')}` }, state.user.displayName, h('small', null, roleLabel(state.user.role))),
      window.OT_WEB ? null : h('button', { class: 'link', onclick: changePassword }, 'Password'),
      window.OT_WEB ? null : h('button', { class: 'link', onclick: signOut }, 'Sign out'),
    ]
    : []);
}

export function roleLabel(r) {
  return { admin: 'Administrator', team_leader: 'Team leader', viewer: 'Read-only' }[r] || r;
}

async function route() {
  if (!state.user) return;
  const [, name = 'day', ...rest] = (location.hash || '#/day').slice(1).split('/');
  renderChrome();
  const loader = views[name] || views.day;
  if (leaveGuard && leaveGuard() && !confirm('You have unsaved changes. Leave this page without saving?')) {
    history.back();
    return;
  }
  leaveGuard = null;
  try {
    const mod = await loader();
    await mod.render(main, rest);
  } catch (err) {
    console.error(err);
    clear(main, h('div', { class: 'panel error' }, err instanceof ApiError ? err.message : 'Something went wrong loading this page.'));
  }
}

function renderLogin(needsSetup) {
  const err = h('p', { class: 'form-error', role: 'alert' });
  const user = h('input', { name: 'username', autocomplete: 'username', required: true, autofocus: true });
  const pw = h('input', { name: 'password', type: 'password', autocomplete: 'current-password', required: true });
  const btn = h('button', { class: 'primary', type: 'submit' }, 'Sign in');
  const form = h('form', {
    class: 'login panel',
    onsubmit: async (e) => {
      e.preventDefault();
      btn.disabled = true;
      err.textContent = '';
      try {
        await post('/api/login', { username: user.value, password: pw.value });
        location.hash = '#/day';
        await bootstrap();
      } catch (ex) {
        err.textContent = ex.message;
      } finally {
        btn.disabled = false;
      }
    },
  },
  h('h2', null, 'Sign in'),
  needsSetup ? h('p', { class: 'note' }, 'No accounts exist yet. An administrator must create the first account on the server: npm run cli -- create-user <name> admin') : null,
  h('label', null, 'Username', user),
  h('label', null, 'Password', pw),
  err, btn);
  clear(main, form);
}

async function signOut() {
  if (leaveGuard && leaveGuard() && !confirm('You have unsaved changes. Sign out anyway?')) return;
  leaveGuard = null;
  await post('/api/logout');
  state.user = null;
  state.permissions = [];
  location.hash = '';
  bootstrap();
}

function changePassword() {
  const cur = h('input', { type: 'password', autocomplete: 'current-password' });
  const next = h('input', { type: 'password', autocomplete: 'new-password', minlength: 10 });
  modal('Change password', [h('label', null, 'Current password', cur), h('label', null, 'New password (10+ characters)', next)], {
    actions: [{ label: 'Cancel' }, {
      label: 'Change', class: 'primary', keepOpen: true,
      onClick: async (e, close) => {
        try {
          await post('/api/me/password', { current: cur.value, next: next.value });
          toast('Password changed.', 'ok');
          close();
        } catch (ex) {
          toast(ex.message, 'error');
        }
      },
    }],
  });
}

window.addEventListener('hashchange', route);
window.addEventListener('ot:signed-out', () => {
  if (!state.user) return;
  toast('Your session has ended. Please sign in again.', 'error');
  state.user = null;
  state.permissions = [];
  leaveGuard = null;
  renderChrome();
  renderLogin(false);
});

export async function refreshPeriods() {
  const b = await get('/api/bootstrap');
  state.periods = b.periods;
  state.today = b.today;
  state.tomorrow = b.tomorrow;
}

bootstrap().catch((e) => clear(main, h('div', { class: 'panel error' }, `Cannot reach the server: ${e.message}`)));
