import { html, mount, on } from '/js/dom.js';
import { t, onLangChange } from '/js/i18n.js';
import { get } from '/js/api.js';
import { dateTime } from '/js/format.js';
import { loading } from '/js/ui.js';

export async function auditView(container) {
  const f = { action: '', targetType: '', targetId: '' };
  let page = 1;
  let data = null;
  async function load() {
    const p = new URLSearchParams({ page: String(page), pageSize: '50' });
    for (const [k, v] of Object.entries(f)) if (v) p.set(k, v);
    data = await get(`/api/admin/audit?${p}`);
  }
  function render() {
    const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
    mount(
      container,
      html`<div class="page page--admin">
        <div class="page__head"><h1>${t('admin.nav.audit')}</h1><span class="badge">${data.total}</span></div>
        <form class="filters" data-filter>
          <input name="action" value="${f.action}" placeholder="${t('admin.action')} (balance.credit…)" aria-label="${t('admin.action')}">
          <select name="targetType" aria-label="${t('admin.target')}">
            ${['', 'user', 'match', 'market', 'selection', 'settings'].map((x) => html`<option value="${x}" ${f.targetType === x ? 'selected' : ''}>${x || t('admin.all')}</option>`)}
          </select>
          <input name="targetId" type="number" min="1" value="${f.targetId}" placeholder="ID" aria-label="ID">
          <button class="btn btn--primary" type="submit">${t('admin.search')}</button>
        </form>
        <div class="table-wrap"><table class="table">
          <thead><tr><th>${t('admin.time')}</th><th>${t('admin.by')}</th><th>${t('admin.action')}</th><th>${t('admin.target')}</th><th>${t('admin.details')}</th><th>IP</th></tr></thead>
          <tbody>${data.items.map(
            (a) => html`<tr><td>${dateTime(a.createdAt)}</td><td>${a.adminUsername}</td><td><code>${a.action}</code></td>
              <td>${a.targetType ?? ''} ${a.targetId ?? ''}</td><td class="mono-wrap small">${a.payload ? JSON.stringify(a.payload) : ''}</td><td class="small">${a.ip ?? ''}</td></tr>`,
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
    on(container, 'submit', '[data-filter]', async (e, form) => {
      e.preventDefault();
      Object.assign(f, { action: form.elements.action.value.trim(), targetType: form.elements.targetType.value, targetId: form.elements.targetId.value });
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
