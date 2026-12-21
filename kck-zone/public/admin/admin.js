// Admin SPA entry. Reuses the client's DOM/API/i18n/socket modules.
import { $, $$, html, mount, on } from '/js/dom.js';
import { setLang, initialLang, getLang, t, errorText, onLangChange } from '/js/i18n.js';
import { get, post } from '/js/api.js';
import { state, setUser, on as onStore, emit } from '/js/store.js';
import { connect, reconnect } from '/js/socket.js';
import { route, start } from '/js/router.js';
import { toast } from '/js/ui.js';
import { dashboardView } from './views/dashboard.js';
import { usersView, userDetailView } from './views/users.js';
import { matchesView, matchDetailView } from './views/matches.js';
import { settingsView } from './views/settings.js';
import { auditView } from './views/audit.js';

const isAdmin = () => state.user?.role === 'admin';

function applyStatic() {
  for (const el of $$('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of $$('[data-i18n-aria]')) el.setAttribute('aria-label', t(el.dataset.i18nAria));
}

function renderChrome() {
  $('[data-admin-nav]').hidden = !isAdmin();
  $('[data-admin-logout]').hidden = !isAdmin();
  $('[data-admin-user]').textContent = isAdmin() ? state.user.username : '';
}

/** Wrap a view: only admins get in; everybody else sees the admin login form. */
const guard = (view) => async (container, ctx) => (isAdmin() ? view(container, ctx) : loginView(container));

async function loginView(container) {
  let error = '';
  const render = () =>
    mount(
      container,
      html`<div class="page page--auth">
        <form class="card auth" data-login novalidate>
          <h1>${t('admin.login')}</h1>
          <label class="field"><span>${t('auth.username')}</span><input name="username" autocomplete="username" required></label>
          <label class="field"><span>${t('auth.password')}</span><input name="password" type="password" autocomplete="current-password" required></label>
          ${error ? html`<div class="alert alert--error" role="alert">${error}</div>` : ''}
          <button class="btn btn--primary btn--block" type="submit">${t('auth.login')}</button>
        </form>
      </div>`,
    );
  render();
  return on(container, 'submit', '[data-login]', async (e, f) => {
    e.preventDefault();
    try {
      const res = await post('/api/admin/login', { username: f.username.value.trim(), password: f.password.value });
      setUser(res.user);
      reconnect();
      emit('navigate', location.pathname.startsWith('/admin') ? location.pathname : '/admin');
    } catch (err) {
      error = errorText(err);
      render();
    }
  });
}

async function boot() {
  let me = null;
  try {
    me = (await get('/api/auth/me')).user;
  } catch {
    /* offline */
  }
  await setLang(me?.lang || initialLang());
  setUser(me);
  applyStatic();
  renderChrome();
  onStore('user', renderChrome);
  onLangChange(() => (applyStatic(), renderChrome()));
  onStore('ws:admin:activity', (a) => {
    if (a.kind === 'bet') toast(t('admin.activity.bet', { user: a.userId, stake: a.stake }), 'info', 5000);
    if (a.kind === 'win') toast(t('admin.activity.win', { user: a.userId, payout: a.payout }), 'success', 5000);
  });
  onStore('ws:session:revoked', () => setUser(null));
  document.addEventListener('click', async (e) => {
    if (e.target.closest('[data-lang-toggle]')) await setLang(getLang() === 'sq' ? 'en' : 'sq');
    if (e.target.closest('[data-admin-logout]')) {
      await post('/api/auth/logout');
      setUser(null);
      reconnect();
      emit('navigate', '/admin');
    }
  });
  connect();
  route(/^\/admin\/?$/, guard(dashboardView), { nav: 'dashboard' });
  route(/^\/admin\/users$/, guard(usersView), { nav: 'users' });
  route(/^\/admin\/users\/(\d+)$/, guard(userDetailView), { nav: 'users' });
  route(/^\/admin\/matches$/, guard(matchesView), { nav: 'matches' });
  route(/^\/admin\/matches\/(\d+)$/, guard(matchDetailView), { nav: 'matches' });
  route(/^\/admin\/settings$/, guard(settingsView), { nav: 'settings' });
  route(/^\/admin\/audit$/, guard(auditView), { nav: 'audit' });
  onStore('user', () => emit('navigate', location.pathname));
  start($('#app'), (c) => mount(c, html`<div class="page"><h1>${t('common.notFound')}</h1></div>`));
}

boot();
