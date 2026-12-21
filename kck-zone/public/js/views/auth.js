// Login / register pages.
import { html, mount, on, $ } from '../dom.js';
import { t, errorText, setLang, getLang } from '../i18n.js';
import { post } from '../api.js';
import { setUser, emit } from '../store.js';
import { reconnect } from '../socket.js';
import { money } from '../format.js';
import { toast } from '../ui.js';

export function authView(mode) {
  return async (container, { query }) => {
    const next = query.get('next') || '/';
    let error = '';
    function render() {
      const reg = mode === 'register';
      mount(
        container,
        html`<div class="page page--auth">
          <form class="card auth" novalidate>
            <h1>${reg ? t('auth.register') : t('auth.login')}</h1>
            <p class="muted small">${t('auth.virtualNote')}</p>
            <label class="field">
              <span>${t('auth.username')}</span>
              <input name="username" autocomplete="username" required minlength="3" maxlength="20" pattern="[A-Za-z0-9_.]+" aria-describedby="u-hint">
              ${reg ? html`<small id="u-hint" class="muted">${t('auth.usernameHint')}</small>` : ''}
            </label>
            <label class="field">
              <span>${t('auth.password')}</span>
              <input name="password" type="password" autocomplete="${reg ? 'new-password' : 'current-password'}" required minlength="${reg ? 8 : 1}" maxlength="72" aria-describedby="p-hint">
              ${reg ? html`<small id="p-hint" class="muted">${t('auth.passwordHint')}</small>` : ''}
            </label>
            ${error ? html`<div class="alert alert--error" role="alert">${error}</div>` : ''}
            <button class="btn btn--primary btn--block" type="submit">${reg ? t('auth.register') : t('auth.login')}</button>
            <a class="auth__switch" href="${reg ? '/login' : '/register'}${next !== '/' ? `?next=${encodeURIComponent(next)}` : ''}" data-link>${reg ? t('auth.haveAccount') : t('auth.noAccount')}</a>
          </form>
        </div>`,
      );
    }
    render();
    const off = on(container, 'submit', 'form', async (e, form) => {
      e.preventDefault();
      const btn = $('button[type=submit]', form);
      btn.disabled = true;
      const body = { username: form.username.value.trim(), password: form.password.value };
      try {
        const res = await post(mode === 'register' ? '/api/auth/register' : '/api/auth/login', mode === 'register' ? { ...body, lang: getLang() } : body);
        setUser(res.user);
        if (res.user.lang && res.user.lang !== getLang()) await setLang(res.user.lang);
        reconnect();
        if (mode === 'register') toast(t('auth.welcome', { name: res.user.username, amount: money(res.user.balance) }), 'success', 6000);
        emit('navigate', next.startsWith('/') && !next.startsWith('//') ? next : '/');
      } catch (err) {
        error = errorText(err);
        render();
        $('input[name=username]', container).value = body.username;
      }
    });
    return off;
  };
}
