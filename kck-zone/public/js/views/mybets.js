// My bets: open / settled, live refresh on settlement.
import { html, mount, on } from '../dom.js';
import { t, onLangChange } from '../i18n.js';
import { get } from '../api.js';
import { money, odds as fmtOdds, dateTime } from '../format.js';
import { state, on as onStore, emit } from '../store.js';
import { selectionLabel, marketTitle } from '../labels.js';
import { loading, errorBox } from '../ui.js';

function betCard(b) {
  const match = (leg) => ({ home: { name: leg.match.home }, away: { name: leg.match.away } });
  return html`<article class="bet bet--${b.status}">
    <header class="bet__head">
      <span>${b.type === 'single' ? t('bets.single') : t('bets.multiple', { n: b.legs.length })} · #${b.id}</span>
      <span class="status status--${b.status}">${t(`bets.status.${b.status}`)}</span>
    </header>
    <ul class="bet__legs">
      ${b.legs.map(
        (l) => html`<li class="leg leg--${l.result}">
          <div>
            <div class="leg__sel">${selectionLabel(l.market.type, l.market.line, l.market.key, match(l))} <span class="muted">@ ${fmtOdds(l.odds)}</span></div>
            <div class="leg__market muted">${marketTitle(l.market.type, l.market.line, match(l))}</div>
            <a class="leg__match" href="/match/${l.match.id}" data-link>${l.match.home} – ${l.match.away}
              ${l.match.status === 'scheduled' ? '' : html`<b>${l.match.score[0]}:${l.match.score[1]}</b>`}
              ${l.match.status === 'live' ? html`<span class="live-badge small"><span class="dot-live" aria-hidden="true"></span>${l.match.minute}'</span>` : ''}</a>
          </div>
          <span class="leg__result">${t(`bets.leg.${l.result}`)}</span>
        </li>`,
      )}
    </ul>
    <dl class="bet__foot">
      <div><dt>${t('bets.stake')}</dt><dd>${money(b.stake)}</dd></div>
      <div><dt>${t('bets.odds')}</dt><dd>${fmtOdds(b.totalOdds)}</dd></div>
      ${b.status === 'open'
        ? html`<div><dt>${t('bets.potential')}</dt><dd>${money(b.potentialWin)}</dd></div>`
        : html`<div><dt>${t('bets.payout')}</dt><dd class="${b.payout > 0 ? 'win' : ''}">${money(b.payout ?? 0)}</dd></div>`}
    </dl>
    <time class="bet__time muted small">${dateTime(b.createdAt)}</time>
  </article>`;
}

export async function myBetsView(container, { query }) {
  if (!state.user) {
    emit('navigate', `/login?next=${encodeURIComponent('/bets')}`);
    return () => {};
  }
  let tab = query.get('tab') === 'settled' ? 'settled' : 'open';
  let items = [];
  let next = null;
  const unsubs = [];

  async function load(more = false) {
    const res = await get(`/api/me/bets?status=${tab}&limit=20${more && next ? `&before=${next}` : ''}`);
    items = more ? [...items, ...res.items] : res.items;
    next = res.nextBefore;
  }

  function render() {
    mount(
      container,
      html`<div class="page page--narrow">
        <div class="page__head">
          <h1>${t('bets.title')}</h1>
          <nav class="tabs">
            <button type="button" class="${tab === 'open' ? 'is-active' : ''}" data-tab="open" aria-pressed="${tab === 'open'}">${t('bets.open')}</button>
            <button type="button" class="${tab === 'settled' ? 'is-active' : ''}" data-tab="settled" aria-pressed="${tab === 'settled'}">${t('bets.settled')}</button>
          </nav>
        </div>
        ${items.length ? html`<div class="bets">${items.map(betCard)}</div>` : html`<p class="empty">${t('bets.empty')}</p>`}
        ${next ? html`<button type="button" class="btn btn--ghost btn--block" data-more>${t('bets.more')}</button>` : ''}
      </div>`,
    );
  }

  mount(container, loading());
  try {
    await load();
  } catch {
    mount(container, errorBox(t('common.error')));
    return () => {};
  }
  render();
  const refresh = async () => {
    await load();
    render();
  };
  unsubs.push(
    on(container, 'click', '[data-tab]', async (e, b) => {
      tab = b.dataset.tab;
      history.replaceState({}, '', `/bets${tab === 'settled' ? '?tab=settled' : ''}`);
      await refresh();
    }),
  );
  unsubs.push(on(container, 'click', '[data-more]', async () => (await load(true), render())));
  unsubs.push(onStore('ws:bet:settled', refresh));
  unsubs.push(onStore('bets:changed', refresh));
  unsubs.push(onStore('ws:match:update', (u) => items.some((b) => b.legs.some((l) => l.match.id === u.id)) && refresh()));
  unsubs.push(onLangChange(render));
  return () => unsubs.forEach((u) => u());
}
