// Profile: language, password, logout. Provably-fair seeds are added with the casino (Phase 6).
import { html, mount, on, $ } from '../dom.js';
import { t, errorText, setLang, getLang, onLangChange } from '../i18n.js';
import { post, patch } from '../api.js';
import { state, setUser, emit } from '../store.js';
import { reconnect } from '../socket.js';
import { money } from '../format.js';
import { toast } from '../ui.js';

export const profileExtras = []; // (container) => cleanup  — sections added by other modules

export async function profileView(container) {
  if (!state.user) {
    emit('navigate', `/login?next=${encodeURIComponent('/profile')}`);
    return () => {};
  }
  const cleanups = [];
  function render() {
    const u = state.user;
    if (!u) return;
    mount(
      container,
      html`<div class="page page--narrow">
        <div class="page__head"><h1>${t('profile.title')}</h1></div>
        <section class="card">
          <dl class="kv">
            <div><dt>${t('profile.username')}</dt><dd>${u.username}</dd></div>
            <div><dt>${t('header.balance')}</dt><dd>${money(u.balance)}</dd></div>
          </dl>
          <p class="muted small">${t('profile.demoNote')}</p>
          <a class="btn btn--ghost btn--sm" href="/transactions" data-link>${t('nav.transactions')}</a>
        </section>
        <section class="card">
          <h2>${t('profile.language')}</h2>
          <div class="segmented">
            <button type="button" data-lang="sq" class="${getLang() === 'sq' ? 'is-active' : ''}" aria-pressed="${getLang() === 'sq'}">Shqip</button>
            <button type="button" data-lang="en" class="${getLang() === 'en' ? 'is-active' : ''}" aria-pressed="${getLang() === 'en'}">English</button>
          </div>
        </section>
        <div data-extras></div>
        <section class="card">
          <h2>${t('profile.password')}</h2>
          <form data-pw novalidate>
            <label class="field"><span>${t('profile.current')}</span><input name="current" type="password" autocomplete="current-password" required></label>
            <label class="field"><span>${t('profile.new')}</span><input name="next" type="password" autocomplete="new-password" minlength="8" maxlength="72" required></label>
            <button class="btn btn--primary" type="submit">${t('profile.save')}</button>
          </form>
        </section>
        <button type="button" class="btn btn--danger btn--block" data-logout>${t('header.logout')}</button>
      </div>`,
    );
    for (const c of cleanups.splice(0)) c?.();
    for (const extra of profileExtras) cleanups.push(extra($('[data-extras]', container)));
  }
  render();
  const offs = [
    on(container, 'click', '[data-lang]', async (e, b) => {
      await setLang(b.dataset.lang);
      try {
        const res = await patch('/api/me/profile', { lang: b.dataset.lang });
        setUser(res.user);
      } catch {
        /* language still switched locally */
      }
    }),
    on(container, 'submit', '[data-pw]', async (e, form) => {
      e.preventDefault();
      try {
        await post('/api/auth/password', { currentPassword: form.current.value, newPassword: form.next.value });
        form.reset();
        toast(t('profile.passwordChanged'), 'success');
      } catch (err) {
        toast(errorText(err), 'error');
      }
    }),
    on(container, 'click', '[data-logout]', async () => {
      await post('/api/auth/logout');
      setUser(null);
      reconnect();
      toast(t('auth.loggedOut'));
      emit('navigate', '/');
    }),
    onLangChange(render),
  ];
  return () => {
    offs.forEach((o) => o());
    cleanups.forEach((c) => c?.());
  };
}
