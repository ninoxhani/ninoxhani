// Sports list: Live / Upcoming tabs, league filter, main markets, live updates.
import { html, mount, on, $, $$, flash } from '../dom.js';
import { t, onLangChange } from '../i18n.js';
import { get } from '../api.js';
import { countdown } from '../format.js';
import { serverNow, on as onStore } from '../store.js';
import { sub } from '../socket.js';
import { oddsButton, registerMarket, applyOddsChanges, applyMarketStatus, handleOddsClick, markSelected } from '../odds.js';
import { loading, errorBox } from '../ui.js';
import { statusBadge, scoreText } from './shared.js';

const MAIN = [
  ['1X2', null],
  ['OU', 25],
  ['BTTS', null],
];

function matchRow(m) {
  for (const mk of m.markets) registerMarket(m, mk);
  const cell = (type, line) => {
    const mk = m.markets.find((x) => x.type === type && x.line === line);
    return html`<div class="mrow__market mrow__market--${type}" role="group" aria-label="${t(`market.short.${type}`)}">
      ${mk ? mk.selections.map((s) => oddsButton(m, mk, s, { compact: true })) : ''}
    </div>`;
  };
  return html`<article class="mrow${m.status === 'live' ? ' is-live' : ''}" data-match="${m.id}">
    <a class="mrow__teams" href="/match/${m.id}" data-link>
      <span class="mrow__time" data-clock data-kickoff="${m.kickoffAt}">${statusBadge(m)}</span>
      <span class="mrow__team"><span>${m.home.name}</span><b data-score-home>${m.status === 'scheduled' ? '' : m.score[0]}</b></span>
      <span class="mrow__team"><span>${m.away.name}</span><b data-score-away>${m.status === 'scheduled' ? '' : m.score[1]}</b></span>
      <span class="mrow__league">${m.league}</span>
    </a>
    ${MAIN.map(([type, line]) => cell(type, line))}
    <a class="mrow__more" href="/match/${m.id}" data-link aria-label="${t('sports.moreLabel', { n: m.marketCount })}">${t('sports.more', { n: Math.max(0, m.marketCount - 3) })}</a>
  </article>`;
}

function headerRow() {
  return html`<div class="mrow mrow--head" aria-hidden="true">
    <span></span>
    <span class="mrow__market">${t('market.short.1X2')}</span>
    <span class="mrow__market">${t('market.short.OU')}</span>
    <span class="mrow__market">${t('market.short.BTTS')}</span>
    <span></span>
  </div>`;
}

export async function sportsView(container, { tab = 'all' }) {
  let league = '';
  let data = { live: [], upcoming: [] };
  let refetchTimer = null;
  const unsubs = [];

  async function load() {
    const [live, upcoming] = await Promise.all([
      tab !== 'upcoming' ? get('/api/sports/matches?status=live') : { matches: [] },
      tab !== 'live' ? get('/api/sports/matches?status=upcoming') : { matches: [] },
    ]);
    data = { live: live.matches, upcoming: upcoming.matches };
  }

  function section(title, list, emptyText, id) {
    const filtered = league ? list.filter((m) => m.league === league) : list;
    return html`<section class="section" aria-labelledby="${id}">
      <h2 class="section__title" id="${id}">${title} <span class="badge">${filtered.length}</span></h2>
      ${filtered.length ? html`<div class="mlist">${headerRow()}${filtered.map(matchRow)}</div>` : html`<p class="empty">${emptyText}</p>`}
    </section>`;
  }

  function render() {
    const leagues = [...new Set([...data.live, ...data.upcoming].map((m) => m.league))].sort();
    mount(
      container,
      html`<div class="page">
        <div class="page__head">
          <h1>${tab === 'live' ? t('sports.live') : tab === 'upcoming' ? t('sports.upcoming') : t('sports.title')}</h1>
          <nav class="tabs" aria-label="${t('sports.title')}">
            <a href="/" data-link class="${tab === 'all' ? 'is-active' : ''}">${t('sports.title')}</a>
            <a href="/live" data-link class="${tab === 'live' ? 'is-active' : ''}"><span class="dot-live" aria-hidden="true"></span>${t('sports.live')}</a>
            <a href="/upcoming" data-link class="${tab === 'upcoming' ? 'is-active' : ''}">${t('sports.upcoming')}</a>
          </nav>
        </div>
        <div class="chips" role="toolbar" aria-label="${t('sports.allLeagues')}">
          <button type="button" class="chip${league === '' ? ' is-active' : ''}" data-league="" aria-pressed="${league === ''}">${t('sports.allLeagues')}</button>
          ${leagues.map((l) => html`<button type="button" class="chip${league === l ? ' is-active' : ''}" data-league="${l}" aria-pressed="${league === l}">${l}</button>`)}
        </div>
        ${tab !== 'upcoming' ? section(t('sports.live'), data.live, t('sports.noLive'), 'sec-live') : ''}
        ${tab !== 'live' ? section(t('sports.upcoming'), data.upcoming, t('sports.noUpcoming'), 'sec-upcoming') : ''}
      </div>`,
    );
    tickClocks();
  }

  function tickClocks() {
    for (const el of $$('[data-clock]', container)) {
      const row = el.closest('[data-match]');
      if (row?.classList.contains('is-live')) continue;
      const k = Number(el.dataset.kickoff);
      const left = k - serverNow();
      const c = $('.countdown', el);
      if (c) c.textContent = left > 0 ? countdown(left) : t('sports.startingNow');
    }
  }

  function scheduleRefetch() {
    clearTimeout(refetchTimer);
    refetchTimer = setTimeout(async () => {
      try {
        await load();
        render();
      } catch {
        /* keep current view */
      }
    }, 400);
  }

  mount(container, loading());
  try {
    await load();
  } catch (err) {
    mount(container, errorBox(t('common.error')));
    return () => {};
  }
  render();

  unsubs.push(sub('sports'));
  unsubs.push(on(container, 'click', '[data-sel]', (e, btn) => handleOddsClick(btn)));
  unsubs.push(
    on(container, 'click', '[data-league]', (e, btn) => {
      league = btn.dataset.league;
      render();
    }),
  );
  unsubs.push(onStore('ws:odds', ({ changes }) => applyOddsChanges(changes, container)));
  unsubs.push(onStore('ws:market:status', ({ statuses }) => applyMarketStatus(statuses, container)));
  unsubs.push(
    onStore('ws:match:update', (u) => {
      const row = $(`[data-match="${u.id}"]`, container);
      if (!row) return;
      const wasLive = row.classList.contains('is-live');
      if (u.status !== 'live' || !wasLive) return scheduleRefetch(); // kickoff / full time: move between sections
      $('[data-score-home]', row).textContent = u.score[0];
      $('[data-score-away]', row).textContent = u.score[1];
      $('[data-clock]', row).innerHTML = String(statusBadge(u));
    }),
  );
  unsubs.push(
    onStore('ws:match:goal', (g) => {
      const row = $(`[data-match="${g.id}"]`, container);
      if (row) flash(row, 'is-goal', 2500);
    }),
  );
  unsubs.push(onStore('ws:match:list', scheduleRefetch));
  unsubs.push(onStore('slip', () => markSelected(container)));
  unsubs.push(onStore('socket', ({ connected }) => connected && scheduleRefetch()));
  unsubs.push(onLangChange(render));
  const clock = setInterval(tickClocks, 1000);

  return () => {
    clearInterval(clock);
    clearTimeout(refetchTimer);
    for (const u of unsubs) u();
  };
}
