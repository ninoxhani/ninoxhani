// Toasts and confirm dialogs (accessible: aria-live region, native <dialog>).
import { html, mount, esc } from './dom.js';
import { t } from './i18n.js';

export function toast(text, kind = 'info', ms = 4000) {
  const box = document.getElementById('toasts');
  if (!box) return;
  const el = document.createElement('div');
  el.className = `toast toast--${kind}`;
  el.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  el.textContent = text;
  box.appendChild(el);
  setTimeout(() => el.classList.add('is-leaving'), ms - 300);
  setTimeout(() => el.remove(), ms);
}

/** Promise<boolean>. `body` is plain text (escaped). */
export function confirmDialog({ title, body, confirmLabel = t('common.confirm'), danger = false }) {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'dialog';
    mount(
      dlg,
      html`<form method="dialog" class="dialog__inner">
        <h2 class="dialog__title">${title}</h2>
        <p class="dialog__body">${body}</p>
        <div class="dialog__actions">
          <button value="cancel" class="btn btn--ghost">${t('common.cancel')}</button>
          <button value="ok" class="btn ${danger ? 'btn--danger' : 'btn--primary'}">${confirmLabel}</button>
        </div>
      </form>`,
    );
    document.body.appendChild(dlg);
    dlg.addEventListener('close', () => {
      resolve(dlg.returnValue === 'ok');
      dlg.remove();
    });
    dlg.showModal();
  });
}

export const loading = () => html`<div class="loading" role="status"><span class="spinner" aria-hidden="true"></span>${t('common.loading')}</div>`;
export const errorBox = (text) => html`<div class="alert alert--error" role="alert">${text}</div>`;
export const escape = esc;
