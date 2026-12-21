import { html, mount, on } from '/js/dom.js';
import { t, errorText, onLangChange } from '/js/i18n.js';
import { get, put } from '/js/api.js';
import { toast, loading } from '/js/ui.js';

const NUMBERS = ['starting_balance', 'min_stake', 'max_stake', 'max_payout', 'max_selections', 'match_real_minutes', 'goal_suspend_seconds', 'min_upcoming_matches', 'odds_walk_seconds'];

export async function settingsView(container) {
  let s = null;
  async function load() {
    s = (await get('/api/admin/settings')).settings;
  }
  function render() {
    mount(
      container,
      html`<div class="page page--admin">
        <div class="page__head"><h1>${t('admin.nav.settings')}</h1></div>
        <form data-settings novalidate>
          <section class="card">
            <h2>${t('admin.limits')}</h2>
            <div class="form-grid">
              ${NUMBERS.map((k) => html`<label class="field"><span>${t(`admin.set.${k}`)}</span><input type="number" step="1" name="${k}" value="${s[k]}"></label>`)}
            </div>
          </section>
          <section class="card">
            <h2>${t('admin.margins')}</h2>
            <div class="form-grid">
              ${Object.entries(s.margins).map(([k, v]) => html`<label class="field"><span>${k} (%)</span><input type="number" step="0.1" min="0" max="50" name="margin_${k}" value="${+(v * 100).toFixed(2)}"></label>`)}
            </div>
          </section>
          <section class="card">
            <h2>${t('admin.games')}</h2>
            <div class="form-grid">
              ${Object.entries(s.games).map(
                ([g, cfg]) => html`<div class="field game-setting">
                  <span><b>${t(`casino.${g}`)}</b></span>
                  <label class="check"><input type="checkbox" name="game_${g}_enabled" ${cfg.enabled ? 'checked' : ''}> ${t('admin.enabled')}</label>
                  ${'edge' in cfg
                    ? html`<label class="field"><span>${t('admin.edge')} (%)</span><input type="number" step="0.1" min="0" max="10" name="game_${g}_edge" value="${+(cfg.edge * 100).toFixed(2)}"></label>`
                    : html`<span class="muted small">${t('game.houseEdge', { edge: '2.70%' })}</span>`}
                </div>`,
              )}
            </div>
          </section>
          <section class="card">
            <h2>${t('admin.security')}</h2>
            <div class="form-grid">
              <label class="field"><span>${t('admin.set.lockout_max')}</span><input type="number" name="lockout_max" value="${s.lockout.max_failed}"></label>
              <label class="field"><span>${t('admin.set.lockout_minutes')}</span><input type="number" name="lockout_minutes" value="${s.lockout.minutes}"></label>
            </div>
          </section>
          <button class="btn btn--primary btn--lg" type="submit">${t('profile.save')}</button>
          <p class="muted small">${t('admin.settingsNote')}</p>
        </form>
      </div>`,
    );
  }
  mount(container, loading());
  await load();
  render();
  const offs = [
    on(container, 'submit', '[data-settings]', async (e, f) => {
      e.preventDefault();
      const num = (name) => Number(f.elements[name].value);
      const patch = {};
      for (const k of NUMBERS) if (num(k) !== s[k]) patch[k] = num(k);
      const margins = Object.fromEntries(Object.keys(s.margins).map((k) => [k, Math.round(num(`margin_${k}`) * 100) / 10000]));
      if (JSON.stringify(margins) !== JSON.stringify(s.margins)) patch.margins = margins;
      const games = Object.fromEntries(
        Object.entries(s.games).map(([g, cfg]) => [
          g,
          'edge' in cfg
            ? { enabled: f.elements[`game_${g}_enabled`].checked, edge: Math.round(num(`game_${g}_edge`) * 100) / 10000 }
            : { enabled: f.elements[`game_${g}_enabled`].checked },
        ]),
      );
      if (JSON.stringify(games) !== JSON.stringify(s.games)) patch.games = games;
      const lockout = { max_failed: num('lockout_max'), minutes: num('lockout_minutes') };
      if (JSON.stringify(lockout) !== JSON.stringify(s.lockout)) patch.lockout = lockout;
      if (!Object.keys(patch).length) return toast(t('admin.noChanges'));
      try {
        s = (await put('/api/admin/settings', patch)).settings;
        toast(t('admin.done'), 'success');
        render();
      } catch (err) {
        const issues = err.details?.issues?.map((i) => i.path.join('.')).join(', ');
        toast(`${errorText(err)}${issues ? ` (${issues})` : ''}`, 'error', 7000);
      }
    }),
    onLangChange(render),
  ];
  return () => offs.forEach((o) => o());
}
