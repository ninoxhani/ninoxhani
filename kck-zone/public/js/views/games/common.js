// Shared pieces for casino game pages.
import { html } from '../../dom.js';
import { t } from '../../i18n.js';
import { get } from '../../api.js';
import { state } from '../../store.js';
import { money } from '../../format.js';

export const mult4 = (m) => `${(m / 10000).toFixed(m >= 1_000_000 ? 0 : 2)}x`; // ten-thousandths
export const mult2 = (m) => `${(m / 100).toFixed(2)}x`; // hundredths

export async function loadGameInfo() {
  try {
    return await get('/api/games');
  } catch {
    return { games: {}, minStake: 50, maxStake: 50000, maxPayout: 1000000 };
  }
}

export async function loadSeed() {
  if (!state.user) return null;
  try {
    return await get('/api/fair/seed');
  } catch {
    return null;
  }
}

export function stakeControl(value, name = 'stake') {
  return html`<label class="field">
    <span>${t('game.stake')}</span>
    <div class="stake">
      <input type="number" inputmode="numeric" min="1" step="1" name="${name}" value="${value}" data-stake="${name}">
      <button type="button" class="chip" data-stake-op="half" data-for="${name}">${t('game.half')}</button>
      <button type="button" class="chip" data-stake-op="double" data-for="${name}">${t('game.double')}</button>
    </div>
  </label>`;
}

/** Wire ½ / 2× buttons (call once per view root). */
export function bindStakeOps(root, getMax = () => Infinity) {
  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-stake-op]');
    if (!b) return;
    const input = root.querySelector(`[data-stake="${b.dataset.for}"]`);
    const v = Number(input.value) || 0;
    input.value = String(Math.max(1, Math.min(getMax(), b.dataset.stakeOp === 'half' ? Math.floor(v / 2) : v * 2)));
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

export function fairPanel(seed) {
  return html`<details class="card fairbox">
    <summary>${t('game.fair')}</summary>
    ${seed
      ? html`<dl class="kv kv--mono">
          <div><dt>${t('game.serverSeedHash')}</dt><dd>${seed.serverSeedHash}</dd></div>
          <div><dt>${t('game.clientSeed')}</dt><dd>${seed.clientSeed}</dd></div>
          <div><dt>${t('game.nonce')}</dt><dd>${seed.nonce}</dd></div>
        </dl>`
      : html`<p class="muted small">${t('fair.loginForSeeds')}</p>`}
    <a href="/fair" data-link>${t('game.fairLink')}</a>
  </details>`;
}

export function rulesPanel(key, extra = '') {
  return html`<details class="card rules"><summary>${t('game.rules')}</summary><p>${t(key)}</p>${extra}</details>`;
}

export const playButtonLabel = (label) => (state.user ? label : t('game.loginToPlay'));
export const loginHref = () => `/login?next=${encodeURIComponent(location.pathname)}`;
export const resultToast = (round) => (round.payout > 0 ? t('game.win', { amount: money(round.payout) }) : t('game.lose'));
