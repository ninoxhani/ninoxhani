// Transactions: the user's own ledger.
import { html, mount, on } from '../dom.js';
import { t, onLangChange } from '../i18n.js';
import { get } from '../api.js';
import { money, signedMoney, dateTime } from '../format.js';
import { state, on as onStore, emit } from '../store.js';
import { loading, errorBox } from '../ui.js';

export async function transactionsView(container) {
  if (!state.user) {
    emit('navigate', `/login?next=${encodeURIComponent('/transactions')}`);
    return () => {};
  }
  let items = [];
  let next = null;
  async function load(more = false) {
    const res = await get(`/api/me/ledger?limit=30${more && next ? `&before=${next}` : ''}`);
    items = more ? [...items, ...res.items] : res.items;
    next = res.nextBefore;
  }
  function render() {
    mount(
      container,
      html`<div class="page page--narrow">
        <div class="page__head"><h1>${t('tx.title')}</h1></div>
        ${items.length
          ? html`<ul class="tx">
              ${items.map(
                (r) => html`<li class="tx__row">
                  <div>
                    <div class="tx__type">${t(`tx.type.${r.type}`)}${r.refType === 'bet' ? html` <span class="muted">#${r.refId}</span>` : ''}</div>
                    <time class="muted small">${dateTime(r.createdAt)}</time>
                    ${r.reason && r.type.startsWith('admin') ? html`<div class="muted small">${r.reason}</div>` : ''}
                  </div>
                  <div class="tx__amounts">
                    <div class="${r.amount > 0 ? 'win' : 'loss'}">${signedMoney(r.amount)}</div>
                    <div class="muted small">${t('tx.balanceAfter')}: ${money(r.balanceAfter)}</div>
                  </div>
                </li>`,
              )}
            </ul>`
          : html`<p class="empty">${t('tx.empty')}</p>`}
        ${next ? html`<button type="button" class="btn btn--ghost btn--block" data-more>${t('tx.more')}</button>` : ''}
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
  const unsubs = [
    on(container, 'click', '[data-more]', async () => (await load(true), render())),
    onStore('ws:balance', async () => (await load(), render())),
    onLangChange(render),
  ];
  return () => unsubs.forEach((u) => u());
}
