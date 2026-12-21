import { html, mount, on, $ } from '/js/dom.js';
import { t, errorText, onLangChange } from '/js/i18n.js';
import { get, post } from '/js/api.js';
import { money, signedMoney, dateTime, odds as fmtOdds } from '/js/format.js';
import { toast, confirmDialog, loading, errorBox } from '/js/ui.js';

export async function usersView(container, { query }) {
  let q = query.get('q') ?? '';
  let status = '';
  let page = 1;
  let data = null;
  async function load() {
    const p = new URLSearchParams({ page: String(page), pageSize: '25', role: 'client' });
    if (q) p.set('q', q);
    if (status) p.set('status', status);
    data = await get(`/api/admin/users?${p}`);
  }
  function render() {
    const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
    mount(
      container,
      html`<div class="page page--admin">
        <div class="page__head"><h1>${t('admin.nav.users')}</h1><span class="badge">${data.total}</span></div>
        <form class="filters" data-filter>
          <input name="q" value="${q}" placeholder="${t('admin.search')}" aria-label="${t('admin.search')}">
          <select name="status" aria-label="${t('admin.status')}">
            <option value="">${t('admin.all')}</option>
            <option value="active" ${status === 'active' ? 'selected' : ''}>${t('admin.status.active')}</option>
            <option value="blocked" ${status === 'blocked' ? 'selected' : ''}>${t('admin.status.blocked')}</option>
          </select>
          <button class="btn btn--primary" type="submit">${t('admin.search')}</button>
        </form>
        <div class="table-wrap"><table class="table">
          <thead><tr><th>ID</th><th>${t('auth.username')}</th><th>${t('admin.status')}</th><th class="num">${t('header.balance')}</th><th>${t('admin.created')}</th><th>${t('admin.lastLogin')}</th></tr></thead>
          <tbody>${data.items.map(
            (u) => html`<tr><td>${u.id}</td><td><a href="/admin/users/${u.id}" data-link>${u.username}</a></td>
              <td><span class="status status--${u.status === 'active' ? 'open' : 'lost'}">${t(`admin.status.${u.status}`)}</span></td>
              <td class="num">${money(u.balance)}</td><td>${dateTime(u.createdAt)}</td><td>${u.lastLoginAt ? dateTime(u.lastLoginAt) : '—'}</td></tr>`,
          )}</tbody>
        </table></div>
        <div class="pager">
          <button type="button" class="btn btn--ghost btn--sm" data-page="${page - 1}" ${page > 1 ? '' : 'disabled'}>←</button>
          <span>${page} / ${pages}</span>
          <button type="button" class="btn btn--ghost btn--sm" data-page="${page + 1}" ${page < pages ? '' : 'disabled'}>→</button>
        </div>
      </div>`,
    );
  }
  mount(container, loading());
  await load();
  render();
  const offs = [
    on(container, 'submit', '[data-filter]', async (e, f) => {
      e.preventDefault();
      q = f.q.value.trim();
      status = f.status.value;
      page = 1;
      await load();
      render();
    }),
    on(container, 'click', '[data-page]', async (e, b) => {
      page = Number(b.dataset.page);
      await load();
      render();
    }),
    onLangChange(render),
  ];
  return () => offs.forEach((o) => o());
}

export async function userDetailView(container, { params }) {
  const id = Number(params[0]);
  let u = null;
  let ledger = [];
  let bets = [];
  let rounds = [];
  let tab = 'ledger';
  async function load() {
    const [a, l, b, r] = await Promise.all([
      get(`/api/admin/users/${id}`),
      get(`/api/admin/users/${id}/ledger?limit=50`),
      get(`/api/admin/bets?userId=${id}&limit=30`),
      get(`/api/admin/users/${id}/rounds`),
    ]);
    u = a.user;
    ledger = l.items;
    bets = b.items;
    rounds = r.items;
  }
  function render() {
    mount(
      container,
      html`<div class="page page--admin">
        <a class="back" href="/admin/users" data-link>← ${t('admin.nav.users')}</a>
        <div class="page__head"><h1>${u.username} <span class="muted small">#${u.id}</span></h1>
          <span class="status status--${u.status === 'active' ? 'open' : 'lost'}">${t(`admin.status.${u.status}`)}</span></div>
        <div class="tiles">
          <div class="tile"><div class="tile__label">${t('header.balance')}</div><div class="tile__value">${money(u.balance)}</div></div>
          <div class="tile"><div class="tile__label">${t('admin.ledgerSum')}</div><div class="tile__value ${u.ledgerConsistent ? 'win' : 'loss'}">${money(u.ledgerSum)} ${u.ledgerConsistent ? '✔' : '✘'}</div></div>
          <div class="tile"><div class="tile__label">${t('admin.created')}</div><div class="tile__value small">${dateTime(u.createdAt)}</div></div>
          <div class="tile"><div class="tile__label">${t('admin.lastLogin')}</div><div class="tile__value small">${u.lastLoginAt ? dateTime(u.lastLoginAt) : '—'}</div></div>
        </div>
        <div class="admin-grid">
          <section class="card">
            <h2>${t('admin.adjust')}</h2>
            <form data-adjust novalidate>
              <div class="segmented">
                <label><input type="radio" name="direction" value="credit" checked> ${t('admin.credit')}</label>
                <label><input type="radio" name="direction" value="debit"> ${t('admin.debit')}</label>
              </div>
              <label class="field"><span>${t('admin.amount')}</span><input name="amount" type="number" min="1" step="1" required></label>
              <label class="field"><span>${t('admin.reason')}</span><input name="reason" minlength="3" maxlength="200" required></label>
              <button class="btn btn--primary" type="submit">${t('admin.apply')}</button>
            </form>
          </section>
          <section class="card">
            <h2>${t('admin.account')}</h2>
            <div class="stack">
              ${u.status === 'active'
                ? html`<button type="button" class="btn btn--danger" data-block>${t('admin.block')}</button>`
                : html`<button type="button" class="btn btn--primary" data-unblock>${t('admin.unblock')}</button>`}
              <form data-reset class="inline-form" novalidate>
                <label class="field"><span>${t('profile.new')}</span><input name="pw" type="password" minlength="8" maxlength="72" autocomplete="new-password"></label>
                <button class="btn btn--ghost" type="submit">${t('admin.resetPassword')}</button>
              </form>
            </div>
          </section>
        </div>
        <nav class="tabs">
          ${['ledger', 'bets', 'rounds'].map((x) => html`<button type="button" data-tab="${x}" class="${tab === x ? 'is-active' : ''}">${t(`admin.tab.${x}`)}</button>`)}
        </nav>
        <div class="table-wrap">
          ${tab === 'ledger'
            ? html`<table class="table"><thead><tr><th>ID</th><th>${t('admin.type')}</th><th class="num">${t('admin.amount')}</th><th class="num">${t('tx.balanceAfter')}</th><th>${t('admin.reason')}</th><th>${t('admin.by')}</th><th>${t('admin.time')}</th></tr></thead>
                <tbody>${ledger.map((r) => html`<tr><td>${r.id}</td><td>${t(`tx.type.${r.type}`)}${r.refType ? html` <span class="muted">${r.refType} #${r.refId}</span>` : ''}</td>
                  <td class="num ${r.amount > 0 ? 'win' : 'loss'}">${signedMoney(r.amount)}</td><td class="num">${money(r.balanceAfter)}</td><td>${r.reason ?? ''}</td><td>${r.createdBy ?? '—'}</td><td>${dateTime(r.createdAt)}</td></tr>`)}</tbody></table>`
            : tab === 'bets'
              ? html`<table class="table"><thead><tr><th>ID</th><th>${t('admin.type')}</th><th>${t('admin.legs')}</th><th class="num">${t('bets.stake')}</th><th class="num">${t('bets.odds')}</th><th class="num">${t('bets.payout')}</th><th>${t('admin.status')}</th><th>${t('admin.time')}</th></tr></thead>
                  <tbody>${bets.map((b) => html`<tr><td>${b.id}</td><td>${b.type}</td><td>${b.legs.map((l) => html`<div class="small">${l.match.home} – ${l.match.away}: ${l.market.type}${l.market.line != null ? ` ${l.market.line / 10}` : ''} ${l.market.key} @ ${fmtOdds(l.odds)} <span class="muted">(${l.result})</span></div>`)}</td>
                    <td class="num">${money(b.stake)}</td><td class="num">${fmtOdds(b.totalOdds)}</td><td class="num">${b.payout == null ? '—' : money(b.payout)}</td><td><span class="status status--${b.status}">${t(`bets.status.${b.status}`)}</span></td><td>${dateTime(b.createdAt)}</td></tr>`)}</tbody></table>`
              : html`<table class="table"><thead><tr><th>ID</th><th>${t('fair.game')}</th><th class="num">${t('game.stake')}</th><th class="num">${t('bets.payout')}</th><th>${t('admin.status')}</th><th>${t('admin.time')}</th></tr></thead>
                  <tbody>${rounds.map((r) => html`<tr><td>${r.id}</td><td>${t(`casino.${r.game}`)}</td><td class="num">${money(r.stake)}</td><td class="num">${money(r.payout)}</td><td>${r.status}</td><td>${dateTime(r.createdAt)}</td></tr>`)}</tbody></table>`}
        </div>
      </div>`,
    );
  }
  mount(container, loading());
  try {
    await load();
  } catch (err) {
    mount(container, errorBox(errorText(err)));
    return () => {};
  }
  render();
  const reload = async () => (await load(), render());
  const offs = [
    on(container, 'click', '[data-tab]', (e, b) => ((tab = b.dataset.tab), render())),
    on(container, 'submit', '[data-adjust]', async (e, f) => {
      e.preventDefault();
      const direction = f.direction.value;
      const amount = Math.trunc(Number(f.amount.value));
      const reason = f.reason.value.trim();
      if (!(amount > 0) || reason.length < 3) return toast(t('err.VALIDATION_ERROR'), 'error');
      const ok = await confirmDialog({
        title: t(direction === 'credit' ? 'admin.confirmCredit' : 'admin.confirmDebit'),
        body: t('admin.confirmBody', { user: u.username, amount: money(amount), reason }),
        danger: direction === 'debit',
      });
      if (!ok) return;
      try {
        await post(`/api/admin/users/${id}/balance`, { direction, amount, reason, confirm: true });
        toast(t('admin.done'), 'success');
        await reload();
      } catch (err) {
        toast(errorText(err), 'error');
      }
    }),
    on(container, 'click', '[data-block], [data-unblock]', async (e, b) => {
      const block = b.hasAttribute('data-block');
      const reason = window.prompt(t('admin.reason'));
      if (!reason || reason.trim().length < 3) return;
      try {
        await post(`/api/admin/users/${id}/${block ? 'block' : 'unblock'}`, { reason: reason.trim() });
        toast(t('admin.done'), 'success');
        await reload();
      } catch (err) {
        toast(errorText(err), 'error');
      }
    }),
    on(container, 'submit', '[data-reset]', async (e, f) => {
      e.preventDefault();
      if (!(await confirmDialog({ title: t('admin.resetPassword'), body: u.username }))) return;
      try {
        await post(`/api/admin/users/${id}/reset-password`, { newPassword: f.pw.value });
        f.reset();
        toast(t('admin.done'), 'success');
      } catch (err) {
        toast(errorText(err), 'error');
      }
    }),
    onLangChange(render),
  ];
  return () => offs.forEach((o) => o());
}
