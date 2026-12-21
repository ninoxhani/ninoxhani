import { html, mount, on, $ } from '/js/dom.js';
import { t, errorText, onLangChange } from '/js/i18n.js';
import { get, post, put, del } from '/js/api.js';
import { money, odds as fmtOdds, dateTime } from '/js/format.js';
import { on as onStore } from '/js/store.js';
import { sub } from '/js/socket.js';
import { marketTitle, selectionLabel } from '/js/labels.js';
import { toast, confirmDialog, loading, errorBox } from '/js/ui.js';

const STATUSES = ['', 'live', 'scheduled', 'finished', 'void'];

export async function matchesView(container) {
  let status = '';
  let data = null;
  let teams = [];
  async function load() {
    data = await get(`/api/admin/matches?pageSize=60${status ? `&status=${status}` : ''}`);
  }
  function render() {
    const byLeague = teams.reduce((m, x) => ((m[x.league] ??= []).push(x), m), {});
    mount(
      container,
      html`<div class="page page--admin">
        <div class="page__head"><h1>${t('admin.nav.matches')}</h1>
          <div class="chips">${STATUSES.map((s) => html`<button type="button" class="chip${status === s ? ' is-active' : ''}" data-status="${s}">${s ? t(`admin.mstatus.${s}`) : t('admin.all')}</button>`)}</div>
        </div>
        <details class="card">
          <summary><b>${t('admin.createMatch')}</b></summary>
          <form data-create class="form-grid" novalidate>
            <label class="field"><span>${t('admin.home')}</span><select name="home">${Object.entries(byLeague).map(([l, list]) => html`<optgroup label="${l}">${list.map((x) => html`<option value="${x.id}">${x.name}</option>`)}</optgroup>`)}</select></label>
            <label class="field"><span>${t('admin.away')}</span><select name="away">${Object.entries(byLeague).map(([l, list]) => html`<optgroup label="${l}">${list.map((x) => html`<option value="${x.id}">${x.name}</option>`)}</optgroup>`)}</select></label>
            <label class="field"><span>${t('admin.kickoff')}</span><input name="kickoff" type="datetime-local" required></label>
            <button class="btn btn--primary" type="submit">${t('admin.create')}</button>
          </form>
        </details>
        <div class="table-wrap"><table class="table">
          <thead><tr><th>ID</th><th>${t('admin.kickoff')}</th><th>${t('admin.match')}</th><th>${t('admin.league')}</th><th>${t('admin.status')}</th><th>${t('admin.score')}</th><th class="num">${t('admin.openBets')}</th></tr></thead>
          <tbody>${data.items.map(
            (m) => html`<tr class="${m.status === 'live' ? 'is-live' : ''}"><td>${m.id}</td><td>${dateTime(m.kickoffAt)}</td>
              <td><a href="/admin/matches/${m.id}" data-link>${m.home} – ${m.away}</a>${m.source === 'manual' ? html` <span class="badge">M</span>` : ''}${m.overridden ? html` <span class="badge">✎</span>` : ''}</td>
              <td>${m.league}</td><td>${t(`admin.mstatus.${m.status}`)}${m.status === 'live' ? ` ${m.minute}'` : ''}</td>
              <td>${m.status === 'scheduled' ? '—' : `${m.homeGoals}:${m.awayGoals}`}${m.htHome != null ? html` <span class="muted">(${m.htHome}:${m.htAway})</span>` : ''}</td>
              <td class="num">${m.openBets}</td></tr>`,
          )}</tbody>
        </table></div>
      </div>`,
    );
  }
  mount(container, loading());
  [teams] = await Promise.all([get('/api/admin/teams').then((r) => r.teams), load()]);
  render();
  const offs = [
    on(container, 'click', '[data-status]', async (e, b) => {
      status = b.dataset.status;
      await load();
      render();
    }),
    on(container, 'submit', '[data-create]', async (e, f) => {
      e.preventDefault();
      try {
        const res = await post('/api/admin/matches', {
          homeTeamId: Number(f.home.value),
          awayTeamId: Number(f.away.value),
          kickoffAt: new Date(f.kickoff.value).getTime(),
        });
        toast(t('admin.done'), 'success');
        location.assign(`/admin/matches/${res.match.id}`);
      } catch (err) {
        toast(errorText(err), 'error');
      }
    }),
    onLangChange(render),
  ];
  return () => offs.forEach((o) => o());
}

export async function matchDetailView(container, { params }) {
  const id = Number(params[0]);
  let match = null;
  let liability = new Map();
  let refreshTimer = null;
  async function load() {
    const res = await get(`/api/admin/matches/${id}`);
    match = res.match;
    liability = new Map(res.liability.map((l) => [l.selectionId, l]));
  }
  function render() {
    const isOpen = match.status === 'scheduled' || match.status === 'live';
    mount(
      container,
      html`<div class="page page--admin">
        <a class="back" href="/admin/matches" data-link>← ${t('admin.nav.matches')}</a>
        <div class="page__head">
          <h1>${match.home.name} – ${match.away.name}</h1>
          <span>${t(`admin.mstatus.${match.status}`)}${match.status === 'live' ? ` ${match.minute}'` : ''} · <b>${match.status === 'scheduled' ? '—' : `${match.score[0]}:${match.score[1]}`}</b>${match.ht ? ` (${match.ht[0]}:${match.ht[1]})` : ''}</span>
        </div>
        <div class="admin-grid">
          <section class="card">
            <h2>${t('admin.result')}</h2>
            <form data-result class="form-grid form-grid--4" novalidate>
              <label class="field"><span>${t('admin.ftHome')}</span><input name="home" type="number" min="0" max="30" value="${match.score[0]}"></label>
              <label class="field"><span>${t('admin.ftAway')}</span><input name="away" type="number" min="0" max="30" value="${match.score[1]}"></label>
              <label class="field"><span>${t('admin.htHome')}</span><input name="htHome" type="number" min="0" max="30" value="${match.ht?.[0] ?? 0}"></label>
              <label class="field"><span>${t('admin.htAway')}</span><input name="htAway" type="number" min="0" max="30" value="${match.ht?.[1] ?? 0}"></label>
              <button class="btn btn--primary" type="submit" ${match.status === 'void' ? 'disabled' : ''}>${match.status === 'finished' ? t('admin.override') : t('admin.setResult')}</button>
            </form>
          </section>
          <section class="card">
            <h2>${t('admin.actions')}</h2>
            <div class="stack">
              ${isOpen ? html`<button type="button" class="btn btn--ghost" data-suspend-all>${t('admin.suspendAll')}</button>
                <button type="button" class="btn btn--ghost" data-reopen-all>${t('admin.reopenAll')}</button>` : ''}
              ${match.status !== 'void' ? html`<button type="button" class="btn btn--danger" data-void>${t('admin.void')}</button>` : ''}
            </div>
          </section>
        </div>
        <div class="markets">
          ${match.markets.map(
            (mk) => html`<details class="market" open>
              <summary class="market__title">${marketTitle(mk.type, mk.line, match)} <span class="status status--${mk.status === 'open' ? 'open' : 'lost'}">${mk.status}</span>
                ${isOpen && mk.status !== 'settled' && mk.status !== 'void'
                  ? html`<button type="button" class="btn btn--ghost btn--sm" data-market="${mk.id}" data-act="${mk.status === 'open' ? 'suspend' : 'reopen'}">${mk.status === 'open' ? t('admin.suspend') : t('admin.reopen')}</button>`
                  : ''}</summary>
              <div class="table-wrap"><table class="table table--compact">
                <thead><tr><th>${t('admin.selection')}</th><th class="num">${t('bets.odds')}</th><th>${t('admin.manualOdds')}</th><th class="num">${t('admin.singles')}</th><th class="num">${t('admin.liability')}</th><th class="num">${t('admin.multiples')}</th><th>${t('admin.result')}</th></tr></thead>
                <tbody>${mk.selections.map((s) => {
                  const l = liability.get(s.id);
                  return html`<tr><td>${selectionLabel(mk.type, mk.line, s.key, match)}</td>
                    <td class="num">${fmtOdds(s.odds)}${s.manual ? html` <span class="badge">M</span>` : ''}${s.available ? '' : html` <span class="muted">✕</span>`}</td>
                    <td>${isOpen ? html`<form class="odds-form" data-odds="${s.id}"><input name="odds" type="number" step="0.01" min="1.01" max="500" placeholder="${fmtOdds(s.odds)}" aria-label="${t('admin.manualOdds')}">
                      <button class="btn btn--ghost btn--sm" type="submit">✓</button>${s.manual ? html`<button class="btn btn--ghost btn--sm" type="button" data-clear="${s.id}">✕</button>` : ''}</form>` : ''}</td>
                    <td class="num">${l ? `${l.singles} · ${money(l.singlesStake)}` : '—'}</td>
                    <td class="num">${l ? money(l.singlesPotential) : '—'}</td>
                    <td class="num">${l ? `${l.multiples} · ${money(l.multiplesPotential)}` : '—'}</td>
                    <td>${s.result}</td></tr>`;
                })}</tbody>
              </table></div>
            </details>`,
          )}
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
  const act = async (fn, msg) => {
    try {
      const res = await fn();
      toast(msg ?? t('admin.done'), 'success');
      if (res?.shortfalls?.length) toast(t('admin.shortfalls', { n: res.shortfalls.length, amount: money(res.shortfalls.reduce((s, x) => s + x.shortfall, 0)) }), 'error', 8000);
      await reload();
    } catch (err) {
      toast(errorText(err), 'error');
    }
  };
  const offs = [
    sub(`match:${id}`),
    onStore('ws:match:update', (u) => {
      if (u.id !== id) return;
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(reload, 300);
    }),
    on(container, 'submit', '[data-result]', async (e, f) => {
      e.preventDefault();
      const body = { home: Number(f.home.value), away: Number(f.away.value), htHome: Number(f.htHome.value), htAway: Number(f.htAway.value) };
      const ok = await confirmDialog({ title: t('admin.confirmResult'), body: `${body.home}:${body.away} (${body.htHome}:${body.htAway})` });
      if (ok) act(() => post(`/api/admin/matches/${id}/result`, body));
    }),
    on(container, 'click', '[data-void]', async () => {
      const reason = window.prompt(t('admin.reason'));
      if (reason && reason.trim().length >= 3 && (await confirmDialog({ title: t('admin.void'), body: reason, danger: true }))) {
        act(() => post(`/api/admin/matches/${id}/void`, { reason: reason.trim() }));
      }
    }),
    on(container, 'click', '[data-suspend-all]', () => act(() => post(`/api/admin/matches/${id}/suspend`))),
    on(container, 'click', '[data-reopen-all]', () => act(() => post(`/api/admin/matches/${id}/reopen`))),
    on(container, 'click', '[data-market]', (e, b) => {
      e.preventDefault();
      act(() => post(`/api/admin/markets/${b.dataset.market}/${b.dataset.act}`));
    }),
    on(container, 'submit', '[data-odds]', (e, f) => {
      e.preventDefault();
      const v = Math.round(Number(f.odds.value) * 100);
      if (!(v >= 101 && v <= 50000)) return toast(t('err.VALIDATION_ERROR'), 'error');
      act(() => put(`/api/admin/selections/${f.dataset.odds}/odds`, { odds: v }));
    }),
    on(container, 'click', '[data-clear]', (e, b) => act(() => del(`/api/admin/selections/${b.dataset.clear}/odds`))),
    onLangChange(render),
  ];
  return () => {
    clearTimeout(refreshTimer);
    offs.forEach((o) => o());
  };
}
