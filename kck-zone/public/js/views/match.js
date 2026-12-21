// Match page: all markets grouped and collapsible, live score, events, live odds.
import { html, mount, on, $, flash } from '../dom.js';
import { t, onLangChange } from '../i18n.js';
import { get } from '../api.js';
import { countdown } from '../format.js';
import { serverNow, on as onStore } from '../store.js';
import { sub } from '../socket.js';
import { marketTitle } from '../labels.js';
import { oddsButton, registerMarket, applyOddsChanges, applyMarketStatus, handleOddsClick, markSelected } from '../odds.js';
import { loading, errorBox } from '../ui.js';
import { statusBadge, scoreText } from './shared.js';

const OPEN_BY_DEFAULT = new Set(['1X2', 'DC', 'BTTS', 'OU:25', 'DNB', 'HT1X2']);
const GRID = { CS: 'grid--3', HTFT: 'grid--3' };

export async function matchView(container, { params }) {
  const id = Number(params[0]);
  let match = null;
  const openState = new Map();
  const unsubs = [];

  async function load() {
    match = (await get(`/api/sports/matches/${id}`)).match;
  }

  function header() {
    return html`<header class="match-head" data-head>
      <div class="match-head__league">${match.league}</div>
      <div class="match-head__teams">
        <div class="match-head__team">${match.home.name}</div>
        <div class="match-head__score" aria-live="polite">
          <span class="match-head__nums" data-score>${scoreText(match)}</span>
          <span class="match-head__status" data-status>${statusBadge(match)}</span>
          ${match.ht ? html`<span class="muted small">${t('match.halfTime', { s: `${match.ht[0]}–${match.ht[1]}` })}</span>` : ''}
        </div>
        <div class="match-head__team match-head__team--away">${match.away.name}</div>
      </div>
      ${match.events?.some((e) => e.type === 'goal')
        ? html`<ol class="events" aria-label="${t('sports.events')}">
            ${match.events.filter((e) => e.type === 'goal').map((e) => html`<li class="events__item events__item--${e.team}">⚽ ${e.minute}' ${e.team === 'home' ? match.home.name : match.away.name}</li>`)}
          </ol>`
        : ''}
    </header>`;
  }

  function render() {
    for (const mk of match.markets) registerMarket(match, mk);
    mount(
      container,
      html`<div class="page">
        <a class="back" href="/" data-link>← ${t('sports.back')}</a>
        <h1 class="sr-only">${match.home.name} – ${match.away.name}</h1>
        ${header()}
        <div class="markets">
          ${match.markets.map((mk) => {
            const k = `${mk.type}:${mk.line ?? ''}`;
            const open = openState.has(k) ? openState.get(k) : OPEN_BY_DEFAULT.has(mk.type) || OPEN_BY_DEFAULT.has(`${mk.type}:${mk.line}`);
            return html`<details class="market" data-key="${k}" ${open ? 'open' : ''}>
              <summary class="market__title">${marketTitle(mk.type, mk.line, match)}${mk.status !== 'open' ? html` <span class="lock" aria-label="${t('sports.suspended')}"></span>` : ''}</summary>
              <div class="market__grid ${GRID[mk.type] ?? (mk.selections.length === 3 ? 'grid--3' : 'grid--2')}">
                ${mk.selections.map((s) => oddsButton(match, mk, s))}
              </div>
            </details>`;
          })}
        </div>
      </div>`,
    );
  }

  mount(container, loading());
  try {
    await load();
  } catch (err) {
    mount(container, errorBox(err.status === 404 ? t('match.notFound') : t('common.error')));
    return () => {};
  }
  render();

  unsubs.push(sub(`match:${id}`));
  unsubs.push(on(container, 'click', '[data-sel]', (e, btn) => handleOddsClick(btn)));
  container.addEventListener(
    'toggle',
    (e) => {
      const d = e.target.closest?.('details[data-key]');
      if (d) openState.set(d.dataset.key, d.open);
    },
    true,
  );
  unsubs.push(onStore('ws:odds', (e) => e.matchId === id && applyOddsChanges(e.changes, container)));
  unsubs.push(onStore('ws:market:status', (e) => e.matchId === id && applyMarketStatus(e.statuses, container)));
  unsubs.push(
    onStore('ws:match:update', async (u) => {
      if (u.id !== id) return;
      const statusChanged = u.status !== match.status;
      Object.assign(match, { status: u.status, minute: u.minute, score: u.score, ht: u.ht, suspendedUntil: u.suspendedUntil });
      if (statusChanged) {
        await load();
        return render();
      }
      $('[data-score]', container).textContent = scoreText(match);
      $('[data-status]', container).innerHTML = String(statusBadge(match));
    }),
  );
  unsubs.push(
    onStore('ws:match:goal', async (g) => {
      if (g.id !== id) return;
      await load();
      render();
      flash($('[data-head]', container), 'is-goal', 2500);
    }),
  );
  unsubs.push(onStore('slip', () => markSelected(container)));
  unsubs.push(onLangChange(render));
  const clock = setInterval(() => {
    const c = $('.countdown', container);
    if (c && match.status === 'scheduled') {
      const left = match.kickoffAt - serverNow();
      c.textContent = left > 0 ? countdown(left) : t('sports.startingNow');
    }
  }, 1000);
  return () => {
    clearInterval(clock);
    for (const u of unsubs) u();
  };
}
