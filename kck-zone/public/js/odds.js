// Odds buttons: rendering and live updates shared by the match list, match page and bet slip.
// Each button keeps two independent flags: data-sel-available (selection offered by the engine) and
// data-market-locked (market suspended/closed). It is clickable only when both allow it.
import { html, $$, flash } from './dom.js';
import { odds as fmtOdds } from './format.js';
import { buttonLabel, marketTitle, selectionLabel } from './labels.js';
import * as slip from './betslip.js';

/** Context of every selection rendered on the page (for the bet slip). */
export const registry = new Map();

export function registerMarket(match, market) {
  for (const s of market.selections) {
    registry.set(s.id, {
      selectionId: s.id,
      matchId: match.id,
      marketId: market.id,
      marketType: market.type,
      line: market.line,
      key: s.key,
      odds: s.odds,
      available: s.available && market.status === 'open',
      matchTitle: `${match.home.name} – ${match.away.name}`,
      marketTitle: marketTitle(market.type, market.line, match),
      label: selectionLabel(market.type, market.line, s.key, match),
    });
  }
}

export function oddsButton(match, market, s, { compact = false } = {}) {
  const marketLocked = market.status !== 'open';
  const open = !marketLocked && s.available;
  const label = buttonLabel(market.type, market.line, s.key, match, compact);
  const aria = `${match.home.name} – ${match.away.name}, ${marketTitle(market.type, market.line, match)}: ${selectionLabel(market.type, market.line, s.key, match)}, ${fmtOdds(s.odds)}`;
  const selected = slip.has(s.id);
  return html`<button type="button" class="odds${compact ? ' odds--compact' : ''}${open ? '' : ' is-locked'}${selected ? ' is-selected' : ''}"
      data-sel="${s.id}" data-market="${market.id}" data-odds="${s.odds}"
      data-sel-available="${s.available ? 1 : 0}" data-market-locked="${marketLocked ? 1 : 0}"
      aria-pressed="${selected}" aria-label="${aria}" ${open ? '' : html`aria-disabled="true"`}>
      <span class="odds__label">${label}</span>
      <span class="odds__value">${open ? fmtOdds(s.odds) : html`<span class="lock" aria-hidden="true"></span>`}</span>
    </button>`;
}

function refresh(btn) {
  const open = btn.dataset.selAvailable !== '0' && btn.dataset.marketLocked !== '1';
  const o = Number(btn.dataset.odds);
  btn.classList.toggle('is-locked', !open);
  if (open) btn.removeAttribute('aria-disabled');
  else btn.setAttribute('aria-disabled', 'true');
  const value = btn.querySelector('.odds__value');
  if (value) value.innerHTML = open ? fmtOdds(o) : '<span class="lock" aria-hidden="true"></span>';
  const ctx = registry.get(Number(btn.dataset.sel));
  if (ctx) {
    ctx.odds = o;
    ctx.available = open;
  }
  slip.updateSelection(Number(btn.dataset.sel), o, open);
}

/** Apply `odds` socket changes to every rendered button (and the registry / bet slip). */
export function applyOddsChanges(changes, root = document) {
  for (const c of changes) {
    const ctx = registry.get(c.s);
    if (ctx) ctx.odds = c.o;
    const buttons = $$(`[data-sel="${c.s}"]`, root);
    for (const btn of buttons) {
      btn.dataset.odds = c.o;
      btn.dataset.selAvailable = c.a ? '1' : '0';
      refresh(btn);
      if (c.o > c.p) flash(btn, 'odds--up');
      else if (c.o < c.p) flash(btn, 'odds--down');
    }
    if (!buttons.length) slip.updateSelection(c.s, c.o, c.a);
  }
}

export function applyMarketStatus(statuses, root = document) {
  for (const st of statuses) {
    for (const btn of $$(`[data-market="${st.marketId}"]`, root)) {
      btn.dataset.marketLocked = st.status === 'open' ? '0' : '1';
      refresh(btn);
    }
  }
}

/** Toggle the bet slip from a click on an odds button. */
export function handleOddsClick(btn) {
  if (btn.classList.contains('is-locked')) return;
  const ctx = registry.get(Number(btn.dataset.sel));
  if (!ctx) return;
  slip.toggle({ ...ctx, odds: Number(btn.dataset.odds) || ctx.odds });
}

export function markSelected(root = document) {
  for (const btn of $$('[data-sel]', root)) {
    const selected = slip.has(Number(btn.dataset.sel));
    btn.classList.toggle('is-selected', selected);
    btn.setAttribute('aria-pressed', String(selected));
  }
}
