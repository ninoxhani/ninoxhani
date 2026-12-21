// Dice: pick target and direction, the server rolls 0.00–99.99.
import { html, mount, on, $, flash } from '../../dom.js';
import { t, errorText, onLangChange } from '../../i18n.js';
import { post, get, newKey } from '../../api.js';
import { state } from '../../store.js';
import { money } from '../../format.js';
import { toast } from '../../ui.js';
import { loadGameInfo, loadSeed, stakeControl, bindStakeOps, fairPanel, rulesPanel, playButtonLabel, loginHref, mult4 } from './common.js';

const multiplierFor = (count, edge) => Math.floor(((10000 - Math.round(edge * 10000)) * 10000) / count);

export async function diceView(container) {
  const info = await loadGameInfo();
  const edge = info.games?.dice?.edge ?? 0.01;
  let seed = await loadSeed();
  let target = 5000;
  let direction = 'under';
  let stake = 100;
  let last = null;
  let busy = false;
  let history = [];
  try {
    history = (await get('/api/games/dice/recent')).items;
  } catch {
    /* ignore */
  }

  const count = () => (direction === 'under' ? target : 9999 - target);
  const valid = () => count() >= 200 && count() <= 9800;

  function render() {
    const c = count();
    const m = valid() ? multiplierFor(c, edge) : 0;
    mount(
      container,
      html`<div class="page">
        <a class="back" href="/casino" data-link>← ${t('casino.title')}</a>
        <div class="page__head"><h1>${t('casino.dice')}</h1><span class="muted small">${t('game.houseEdge', { edge: `${(edge * 100).toFixed(2)}%` })}</span></div>
        <div class="game">
          <form class="game__panel card" data-form novalidate>
            ${stakeControl(stake)}
            <div class="segmented">
              <button type="button" data-dir="under" class="${direction === 'under' ? 'is-active' : ''}" aria-pressed="${direction === 'under'}">${t('dice.under')}</button>
              <button type="button" data-dir="over" class="${direction === 'over' ? 'is-active' : ''}" aria-pressed="${direction === 'over'}">${t('dice.over')}</button>
            </div>
            <dl class="kv">
              <div><dt>${t('dice.chance')}</dt><dd data-chance>${(c / 100).toFixed(2)}%</dd></div>
              <div><dt>${t('game.multiplier')}</dt><dd data-mult>${valid() ? mult4(m) : '—'}</dd></div>
              <div><dt>${t('game.payoutOnWin')}</dt><dd class="win" data-pay>${valid() ? money(Math.floor((stake * m) / 10000)) : '—'}</dd></div>
            </dl>
            ${state.user
              ? html`<button class="btn btn--primary btn--block btn--lg" type="submit" data-roll ${busy || !valid() ? 'disabled' : ''}>${playButtonLabel(t('dice.roll'))}</button>`
              : html`<a class="btn btn--primary btn--block btn--lg" href="${loginHref()}" data-link>${t('game.loginToPlay')}</a>`}
          </form>
          <section class="game__stage card dice">
            <div class="dice__result ${last ? (last.status === 'won' ? 'is-win' : 'is-loss') : ''}" aria-live="polite" data-result>
              ${last ? (last.result.roll / 100).toFixed(2) : '—'}
            </div>
            <div class="dice__track" aria-hidden="true">
              <div class="dice__zone dice__zone--${direction}" data-zone></div>
              ${last ? html`<div class="dice__marker ${last.status === 'won' ? 'is-win' : 'is-loss'}" data-marker></div>` : ''}
            </div>
            <label class="field dice__slider">
              <span>${t('dice.target')}: <b data-target-label>${(target / 100).toFixed(2)}</b></span>
              <input type="range" min="1" max="9998" step="1" value="${target}" data-target aria-label="${t('dice.target')}">
            </label>
            <div class="history" aria-label="${t('game.lastResults')}">
              ${history.slice(0, 16).map((h) => html`<span class="pill ${h.status === 'won' ? 'pill--win' : 'pill--loss'}">${(h.result.roll / 100).toFixed(2)}</span>`)}
            </div>
          </section>
        </div>
        ${rulesPanel('dice.rules')}
        ${fairPanel(seed)}
      </div>`,
    );
    const marker = $('[data-marker]', container);
    if (marker) marker.style.setProperty('left', `${last.result.roll / 100}%`);
    update();
  }

  /** Partial update (slider drag / stake typing) without rebuilding the form. */
  function update() {
    const c = count();
    const m = valid() ? multiplierFor(c, edge) : 0;
    $('[data-chance]', container).textContent = `${(c / 100).toFixed(2)}%`;
    $('[data-mult]', container).textContent = valid() ? mult4(m) : '—';
    $('[data-pay]', container).textContent = valid() ? money(Math.floor((stake * m) / 10000)) : '—';
    $('[data-target-label]', container).textContent = (target / 100).toFixed(2);
    const btn = $('[data-roll]', container);
    if (btn) btn.disabled = busy || !valid();
    // Dynamic geometry via CSSOM (allowed by CSP, unlike style attributes).
    const zone = $('[data-zone]', container);
    const pct = target / 100;
    zone.style.setProperty('left', direction === 'under' ? '0%' : `${pct}%`);
    zone.style.setProperty('width', direction === 'under' ? `${pct}%` : `${100 - pct}%`);
  }

  async function roll() {
    if (busy || !valid()) return;
    busy = true;
    render();
    try {
      const { round } = await post('/api/games/dice/roll', { stake, target, direction, idempotencyKey: newKey() });
      last = round;
      history = [{ status: round.status, result: round.result }, ...history].slice(0, 20);
      seed = { ...seed, nonce: (seed?.nonce ?? 0) + 1 };
      if (round.payout > 0) toast(t('game.win', { amount: money(round.payout) }), 'success', 2500);
    } catch (err) {
      toast(errorText(err), 'error');
    } finally {
      busy = false;
      render();
      const r = $('[data-result]', container);
      if (r && last) flash(r, 'pop', 600);
    }
  }

  render();
  bindStakeOps(container, () => info.maxStake);
  const offs = [
    on(container, 'submit', '[data-form]', (e) => (e.preventDefault(), roll())),
    on(container, 'click', '[data-dir]', (e, b) => ((direction = b.dataset.dir), render())),
    on(container, 'input', '[data-target]', (e, el) => {
      target = Number(el.value);
      update();
    }),
    on(container, 'input', '[data-stake]', (e, el) => {
      stake = Math.max(0, Math.trunc(Number(el.value) || 0));
      update();
    }),
    onLangChange(render),
  ];
  return () => offs.forEach((o) => o());
}
