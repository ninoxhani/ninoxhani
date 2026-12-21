// Casino lobby. Game views register themselves in `games` (Phase 6).
import { html, mount } from '../dom.js';
import { t, onLangChange } from '../i18n.js';
import { get } from '../api.js';

export const games = {}; // slug -> view
const LIST = ['crash', 'mines', 'dice', 'roulette'];

export async function casinoView(container) {
  let info = { games: {} };
  try {
    info = await get('/api/games');
  } catch {
    /* lobby still renders */
  }
  function render() {
    mount(
      container,
      html`<div class="page">
        <div class="page__head"><h1>${t('casino.title')}</h1></div>
        <div class="lobby">
          ${LIST.map((g) => {
            const ready = Boolean(games[g]) && info.games?.[g]?.enabled !== false;
            return html`<a class="game-card game-card--${g}${ready ? '' : ' is-disabled'}" href="${ready ? `/casino/${g}` : '#'}" ${ready ? html`data-link` : html`aria-disabled="true"`}>
              <span class="game-card__art" aria-hidden="true"></span>
              <span class="game-card__name">${t(`casino.${g}`)}</span>
              <span class="game-card__desc">${t(`casino.${g}.desc`)}</span>
              <span class="game-card__cta">${ready ? t('casino.play') : t('casino.soon')}</span>
            </a>`;
          })}
        </div>
      </div>`,
    );
  }
  render();
  return onLangChange(render);
}

export async function gameView(container, ctx) {
  const view = games[ctx.params[0]];
  if (!view) {
    mount(container, html`<div class="page"><p class="empty">${t('casino.soon')}</p></div>`);
    return () => {};
  }
  return view(container, ctx);
}
