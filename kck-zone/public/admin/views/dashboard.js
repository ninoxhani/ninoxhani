import { html, mount, on } from '/js/dom.js';
import { t, onLangChange } from '/js/i18n.js';
import { get } from '/js/api.js';
import { money } from '/js/format.js';
import { on as onStore } from '/js/store.js';
import { loading, errorBox } from '/js/ui.js';

const PRODUCTS = ['sports', 'dice', 'roulette', 'mines', 'crash'];

export async function dashboardView(container) {
  let range = 'today';
  let d = null;
  const feed = [];
  async function load() {
    d = await get(`/api/admin/dashboard?range=${range}`);
  }
  const tile = (label, value, cls = '') => html`<div class="tile"><div class="tile__label">${label}</div><div class="tile__value ${cls}">${value}</div></div>`;
  function render() {
    mount(
      container,
      html`<div class="page page--admin">
        <div class="page__head">
          <h1>${t('admin.nav.dashboard')}</h1>
          <div class="segmented">
            <button type="button" data-range="today" class="${range === 'today' ? 'is-active' : ''}">${t('admin.today')}</button>
            <button type="button" data-range="7d" class="${range === '7d' ? 'is-active' : ''}">${t('admin.7d')}</button>
          </div>
        </div>
        <div class="tiles">
          ${tile(t('admin.users'), `${d.users.total ?? 0}`)}
          ${tile(t('admin.activeUsers'), `${d.users.active ?? 0}`)}
          ${tile(t('admin.newUsers'), `${d.users.newUsers ?? 0}`)}
          ${tile(t('admin.openBets'), `${d.openBets.count} · ${money(d.openBets.stake)}`)}
          ${tile(t('admin.exposure'), money(d.openBets.exposure), 'warn')}
          ${tile(t('admin.ggr'), money(d.total.ggr), d.total.ggr >= 0 ? 'win' : 'loss')}
          ${tile(t('admin.liveMatches'), `${d.matches.live ?? 0} / ${d.matches.upcoming ?? 0}`)}
          ${tile(t('admin.virtualSupply'), money(d.virtualSupply))}
        </div>
        <section class="card">
          <h2>${t('admin.byProduct')}</h2>
          <div class="table-wrap"><table class="table">
            <thead><tr><th>${t('admin.product')}</th><th class="num">${t('admin.count')}</th><th class="num">${t('admin.stakes')}</th><th class="num">${t('admin.payouts')}</th><th class="num">${t('admin.ggr')}</th><th class="num">${t('admin.hold')}</th></tr></thead>
            <tbody>
              ${PRODUCTS.map((p) => {
                const x = d.byProduct[p];
                return html`<tr><td>${t(`admin.product.${p}`)}</td><td class="num">${x.count}</td><td class="num">${money(x.stakes)}</td><td class="num">${money(x.payouts)}</td>
                  <td class="num ${x.ggr >= 0 ? 'win' : 'loss'}">${money(x.ggr)}</td><td class="num">${x.stakes ? `${((x.ggr / x.stakes) * 100).toFixed(1)}%` : '—'}</td></tr>`;
              })}
              <tr class="table__total"><td>${t('admin.total')}</td><td class="num">${d.total.count}</td><td class="num">${money(d.total.stakes)}</td><td class="num">${money(d.total.payouts)}</td>
                <td class="num ${d.total.ggr >= 0 ? 'win' : 'loss'}">${money(d.total.ggr)}</td><td class="num">${d.total.stakes ? `${((d.total.ggr / d.total.stakes) * 100).toFixed(1)}%` : '—'}</td></tr>
            </tbody>
          </table></div>
          <p class="muted small">${t('admin.adminMoves', { credits: money(d.admin.credits), debits: money(d.admin.debits) })}</p>
        </section>
        <section class="card">
          <h2>${t('admin.activity')}</h2>
          ${feed.length ? html`<ul class="feed">${feed.map((f) => html`<li>${f}</li>`)}</ul>` : html`<p class="muted small">${t('admin.noActivity')}</p>`}
        </section>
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
  const timer = setInterval(async () => {
    try {
      await load();
      render();
    } catch {
      /* keep */
    }
  }, 15000);
  const offs = [
    on(container, 'click', '[data-range]', async (e, b) => {
      range = b.dataset.range;
      await load();
      render();
    }),
    onStore('ws:admin:activity', (a) => {
      const time = new Date().toLocaleTimeString([], { hour12: false });
      const text =
        a.kind === 'balance'
          ? t('admin.activity.balance', { user: a.userId, amount: money(a.amount) })
          : a.kind === 'bet'
            ? t('admin.activity.bet', { user: a.userId, stake: money(a.stake) })
            : t('admin.activity.win', { user: a.userId, payout: money(a.payout) });
      feed.unshift(`${time} · ${text}`);
      feed.length = Math.min(feed.length, 30);
      render();
    }),
    onLangChange(render),
  ];
  return () => {
    clearInterval(timer);
    offs.forEach((o) => o());
  };
}
