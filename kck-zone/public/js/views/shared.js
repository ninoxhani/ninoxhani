// Small pieces shared by several views.
import { html } from '../dom.js';
import { t } from '../i18n.js';
import { time } from '../format.js';

export function statusBadge(m) {
  if (m.status === 'live') {
    return html`<span class="live-badge"><span class="dot-live" aria-hidden="true"></span>${m.minute === 45 ? t('sports.ht') : t('sports.minute', { m: m.minute })}</span>`;
  }
  if (m.status === 'finished') return html`<span class="muted">${t('sports.ft')}</span>`;
  if (m.status === 'void') return html`<span class="muted">${t('sports.void')}</span>`;
  return html`<span class="kick">${time(m.kickoffAt ?? 0)}</span> <span class="countdown muted"></span>`;
}

export const scoreText = (m) => (m.status === 'scheduled' ? '–' : `${m.score[0]} : ${m.score[1]}`);
