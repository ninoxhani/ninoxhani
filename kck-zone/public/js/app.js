// Client entry: boot, header, live balance, routes.
import { $, $$, html, mount, flash, on } from './dom.js';
import { setLang, initialLang, getLang, t, onLangChange } from './i18n.js';
import { get, post, patch } from './api.js';
import { state, setUser, setBalance, on as onStore, emit } from './store.js';
import { connect, reconnect } from './socket.js';
import { route, start } from './router.js';
import { mountSlip } from './betslip.js';
import { toast } from './ui.js';
import { money } from './format.js';
import { sportsView } from './views/sports.js';
import { matchView } from './views/match.js';
import { myBetsView } from './views/mybets.js';
import { transactionsView } from './views/transactions.js';
import { authView } from './views/auth.js';
import { profileView } from './views/profile.js';
import { casinoView, gameView, games } from './views/casino.js';
import { fairView } from './views/fair.js';
import { diceView } from './views/games/dice.js';
import { rouletteView } from './views/games/roulette.js';
import { minesView } from './views/games/mines.js';
import { crashView } from './views/games/crash.js';

Object.assign(games, { dice: diceView, roulette: rouletteView, mines: minesView, crash: crashView });

function applyStatic() {
  for (const el of $$('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of $$('[data-i18n-aria]')) el.setAttribute('aria-label', t(el.dataset.i18nAria));
  document.title = `KÇK Zone — DEMO`;
}

function renderUserArea() {
  const box = $('#user-area');
  const u = state.user;
  mount(
    box,
    u
      ? html`<a class="balance" href="/transactions" data-link aria-label="${t('header.balance')}: ${money(u.balance)}">
            <span class="balance__label">${t('header.balance')}</span>
            <span class="balance__value" data-balance>${money(u.balance)}</span>
          </a>
          <details class="menu">
            <summary class="menu__btn" aria-label="${t('header.menu')}"><span class="avatar" aria-hidden="true">${u.username.slice(0, 1).toUpperCase()}</span></summary>
            <div class="menu__list" role="menu">
              <div class="menu__name">${u.username}</div>
              <a role="menuitem" href="/profile" data-link>${t('nav.profile')}</a>
              <a role="menuitem" href="/bets" data-link>${t('nav.bets')}</a>
              <a role="menuitem" href="/transactions" data-link>${t('nav.transactions')}</a>
              <a role="menuitem" href="/fair" data-link>${t('nav.fair')}</a>
              <button role="menuitem" type="button" data-logout>${t('header.logout')}</button>
            </div>
          </details>`
      : html`<a class="btn btn--ghost btn--sm" href="/login" data-link>${t('header.login')}</a>
          <a class="btn btn--primary btn--sm" href="/register" data-link>${t('header.register')}</a>`,
  );
}

function notFoundView(container) {
  mount(container, html`<div class="page"><h1>${t('common.notFound')}</h1><a class="btn btn--primary" href="/" data-link>${t('common.home')}</a></div>`);
}

async function boot() {
  let me = null;
  try {
    me = (await get('/api/auth/me')).user;
  } catch {
    /* offline: render anyway */
  }
  await setLang(me?.lang || initialLang());
  setUser(me);
  applyStatic();
  renderUserArea();

  onStore('user', renderUserArea);
  onLangChange(() => (applyStatic(), renderUserArea()));
  onStore('balance', ({ balance, prev }) => {
    const el = $('[data-balance]');
    if (!el) return renderUserArea();
    el.textContent = money(balance);
    if (prev !== undefined && balance !== prev) flash(el.closest('.balance'), balance > prev ? 'is-up' : 'is-down', 1500);
  });
  onStore('ws:balance', (e) => setBalance(e.balance));
  onStore('ws:session:revoked', () => {
    setUser(null);
    toast(t('auth.revoked'), 'error', 6000);
    emit('navigate', '/login');
    setTimeout(reconnect, 500);
  });
  onStore('ws:bet:settled', (e) => {
    const key = `bets.settledToast.${e.status}`;
    toast(t(key, { id: e.betId, amount: money(e.payout) }), e.status === 'won' ? 'success' : 'info', 6000);
  });
  let offlineTimer = null;
  let wasOffline = false;
  onStore('socket', ({ connected }) => {
    clearTimeout(offlineTimer);
    if (!connected) {
      offlineTimer = setTimeout(() => {
        wasOffline = true;
        toast(t('common.offline'), 'error');
      }, 3000);
    } else if (wasOffline) {
      wasOffline = false;
      toast(t('common.online'), 'success');
      get('/api/auth/me').then((r) => r.user && setUser(r.user)).catch(() => {});
    }
  });

  document.addEventListener('click', async (e) => {
    if (e.target.closest('[data-logout]')) {
      await post('/api/auth/logout');
      setUser(null);
      reconnect();
      toast(t('auth.loggedOut'));
      emit('navigate', '/');
    }
    if (e.target.closest('[data-lang-toggle]')) {
      const next = getLang() === 'sq' ? 'en' : 'sq';
      await setLang(next);
      if (state.user) patch('/api/me/profile', { lang: next }).then((r) => setUser(r.user)).catch(() => {});
    }
    if (e.target.closest('#slip-fab')) document.body.classList.add('slip-open');
    const menu = e.target.closest('.menu');
    for (const d of $$('details.menu[open]')) if (d !== menu || e.target.closest('.menu__list a, .menu__list button')) d.open = false;
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      document.body.classList.remove('slip-open');
      for (const d of $$('details.menu[open]')) d.open = false;
    }
  });

  connect();
  mountSlip($('#betslip'));

  route(/^\/$/, sportsView, { tab: 'all', nav: 'sports' });
  route(/^\/live$/, sportsView, { tab: 'live', nav: 'live' });
  route(/^\/upcoming$/, sportsView, { tab: 'upcoming', nav: 'sports' });
  route(/^\/match\/(\d+)$/, matchView, { nav: 'sports' });
  route(/^\/bets$/, myBetsView, { nav: 'bets' });
  route(/^\/transactions$/, transactionsView, { nav: 'profile' });
  route(/^\/casino$/, casinoView, { nav: 'casino' });
  route(/^\/casino\/([a-z]+)$/, gameView, { nav: 'casino' });
  route(/^\/fair$/, fairView, { nav: 'profile', section: 'casino' });
  route(/^\/login$/, authView('login'), { nav: 'profile' });
  route(/^\/register$/, authView('register'), { nav: 'profile' });
  route(/^\/profile$/, profileView, { nav: 'profile' });
  start($('#app'), notFoundView);
}

boot();
