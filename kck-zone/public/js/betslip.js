// Bet slip: drawer on mobile, sidebar on desktop. Persists in localStorage, follows live odds of its
// selections (subscribes to their match rooms), places singles or one multiple.
import { html, mount, on, $ } from './dom.js';
import { t, errorText, onLangChange } from './i18n.js';
import { money, odds as fmtOdds, multipleOdds, payout } from './format.js';
import { post, newKey, ApiError } from './api.js';
import { state, emit, on as onStore } from './store.js';
import { sub, unsub } from './socket.js';
import { toast } from './ui.js';

const STORAGE = 'kck.slip';
const QUICK = [50, 100, 200, 500];

const slip = load();
let root = null;
let busy = false;
let error = null; // { text, oddsChanged?: boolean }
const subscribed = new Set();

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(STORAGE));
    if (s && Array.isArray(s.items)) return { mode: 'single', stake: 50, stakes: {}, acceptChanges: false, ...s };
  } catch {
    /* ignore */
  }
  return { items: [], mode: 'single', stake: 50, stakes: {}, acceptChanges: false };
}

function save() {
  localStorage.setItem(STORAGE, JSON.stringify(slip));
}

export const has = (selectionId) => slip.items.some((i) => i.selectionId === selectionId);
export const count = () => slip.items.length;

function syncRooms() {
  const want = new Set(slip.items.map((i) => i.matchId));
  for (const id of subscribed) if (!want.has(id)) (unsub(`match:${id}`), subscribed.delete(id));
  for (const id of want) if (!subscribed.has(id)) (sub(`match:${id}`), subscribed.add(id));
}

function changed() {
  save();
  syncRooms();
  render();
  emit('slip', { count: slip.items.length, ids: slip.items.map((i) => i.selectionId) });
}

export function toggle(item) {
  error = null;
  const idx = slip.items.findIndex((i) => i.selectionId === item.selectionId);
  if (idx >= 0) {
    slip.items.splice(idx, 1);
  } else {
    // In a multiple, a new pick from the same match replaces the old one.
    if (slip.mode === 'multiple') slip.items = slip.items.filter((i) => i.matchId !== item.matchId);
    slip.items.push({ ...item, prevOdds: null });
    if (slip.items.length >= 2 && slip.mode === 'single' && new Set(slip.items.map((i) => i.matchId)).size === slip.items.length) {
      slip.mode = 'multiple';
    }
  }
  if (slip.items.length < 2) slip.mode = 'single';
  changed();
}

export function updateSelection(selectionId, newOdds, available) {
  const item = slip.items.find((i) => i.selectionId === selectionId);
  if (!item) return;
  if (item.odds !== newOdds) {
    item.prevOdds = item.prevOdds ?? item.odds;
    item.odds = newOdds;
  }
  item.available = available;
  save();
  render();
}

function updateMarket(marketId, open) {
  let touched = false;
  for (const item of slip.items) {
    if (item.marketId === marketId) {
      item.marketLocked = !open;
      touched = true;
    }
  }
  if (touched) (save(), render());
}

const isOpen = (i) => i.available !== false && !i.marketLocked;
const distinctMatches = () => new Set(slip.items.map((i) => i.matchId)).size === slip.items.length;

function totals() {
  if (slip.mode === 'multiple') {
    const total = multipleOdds(slip.items.map((i) => i.odds));
    return { totalOdds: Number(total), stake: slip.stake, potential: payout(slip.stake, total) };
  }
  let stake = 0;
  let potential = 0;
  for (const i of slip.items) {
    const s = slip.stakes[i.selectionId] ?? slip.stake;
    stake += s || 0;
    potential += payout(s, BigInt(i.odds));
  }
  return { totalOdds: null, stake, potential };
}

function render() {
  if (!root) return;
  const n = slip.items.length;
  const fab = $('#slip-fab');
  if (fab) {
    fab.hidden = n === 0;
    $('.slip-fab__count', fab).textContent = String(n);
  }
  const tot = totals();
  const multiple = slip.mode === 'multiple';
  const canPlace =
    n > 0 && !busy && slip.items.every(isOpen) && (!multiple || (n >= 2 && distinctMatches())) && tot.stake > 0;

  mount(
    root,
    html`<div class="slip__head">
        <h2 class="slip__title">${t('slip.title')} <span class="badge">${n}</span></h2>
        <div class="slip__head-actions">
          ${n ? html`<button type="button" class="btn btn--ghost btn--sm" data-act="clear">${t('slip.clear')}</button>` : ''}
          <button type="button" class="btn btn--ghost btn--sm slip__close" data-act="close" aria-label="${t('slip.close')}">✕</button>
        </div>
      </div>
      ${n === 0
        ? html`<p class="slip__empty">${t('slip.empty')}</p>`
        : html`
          ${n >= 2
            ? html`<div class="segmented" role="tablist">
                <button type="button" role="tab" aria-selected="${!multiple}" class="${!multiple ? 'is-active' : ''}" data-act="mode" data-mode="single">${t('slip.single')}</button>
                <button type="button" role="tab" aria-selected="${multiple}" class="${multiple ? 'is-active' : ''}" data-act="mode" data-mode="multiple">${t('slip.multiple')}</button>
              </div>`
            : ''}
          <ul class="slip__items">
            ${slip.items.map(
              (i) => html`<li class="slip-item${isOpen(i) ? '' : ' is-locked'}">
                <div class="slip-item__main">
                  <div class="slip-item__label">${i.label}</div>
                  <div class="slip-item__market">${i.marketTitle}</div>
                  <div class="slip-item__match">${i.matchTitle}</div>
                </div>
                <div class="slip-item__side">
                  <div class="slip-item__odds">
                    ${i.prevOdds && i.prevOdds !== i.odds ? html`<s class="muted">${fmtOdds(i.prevOdds)}</s> ` : ''}
                    ${isOpen(i) ? html`<strong class="${i.prevOdds && i.prevOdds !== i.odds ? (i.odds > i.prevOdds ? 'up' : 'down') : ''}">${fmtOdds(i.odds)}</strong>` : html`<span class="muted">${t('slip.unavailable')}</span>`}
                  </div>
                  <button type="button" class="icon-btn" data-act="remove" data-id="${i.selectionId}" aria-label="${t('slip.remove')}">✕</button>
                </div>
                ${!multiple && n > 1
                  ? html`<label class="slip-item__stake">
                      <span class="sr-only">${t('slip.stake')}</span>
                      <input type="number" inputmode="numeric" min="1" step="1" data-act="stake-one" data-id="${i.selectionId}"
                        value="${slip.stakes[i.selectionId] ?? slip.stake}" aria-label="${t('slip.stake')} – ${i.label}">
                    </label>`
                  : ''}
              </li>`,
            )}
          </ul>
          ${multiple && !distinctMatches() ? html`<p class="alert alert--warn">${t('slip.sameMatch')}</p>` : ''}
          <div class="slip__stake">
            <label for="slip-stake">${multiple || n === 1 ? t('slip.stake') : t('slip.stakeEach')}</label>
            <input id="slip-stake" type="number" inputmode="numeric" min="1" step="1" data-act="stake" value="${slip.stake}">
            <div class="quick">${QUICK.map((q) => html`<button type="button" class="chip" data-act="quick" data-v="${q}">${q}</button>`)}</div>
          </div>
          <dl class="slip__totals">
            ${multiple ? html`<div><dt>${t('slip.totalOdds')}</dt><dd>${fmtOdds(tot.totalOdds)}</dd></div>` : html`<div><dt>${t('slip.totalStake')}</dt><dd>${money(tot.stake)}</dd></div>`}
            <div><dt>${t('slip.potential')}</dt><dd class="win">${money(tot.potential)}</dd></div>
          </dl>
          <label class="check">
            <input type="checkbox" data-act="accept" ${slip.acceptChanges ? 'checked' : ''}>
            <span>${t('slip.acceptChanges')}</span>
          </label>
          ${error
            ? html`<div class="alert ${error.oddsChanged ? 'alert--warn' : 'alert--error'}" role="alert">
                ${error.text}
                ${error.oddsChanged ? html`<button type="button" class="btn btn--sm btn--primary" data-act="accept-place">${t('slip.acceptAndPlace')}</button>` : ''}
              </div>`
            : ''}
          ${state.user
            ? html`<button type="button" class="btn btn--primary btn--block" data-act="place" ${canPlace ? '' : 'disabled'}>
                ${busy ? t('common.loading') : multiple || n === 1 ? t('slip.place') : t('slip.placeMany', { n })}
              </button>`
            : html`<a class="btn btn--primary btn--block" href="/login?next=${encodeURIComponent(location.pathname)}" data-link>${t('slip.loginToBet')}</a>`}
        `}`,
  );
}

async function placeOne(type, stake, items, accept) {
  return post('/api/bets', {
    type,
    stake,
    selections: items.map((i) => ({ selectionId: i.selectionId, odds: i.odds })),
    acceptOddsChanges: accept,
    idempotencyKey: newKey(),
  });
}

function applyChanges(details) {
  for (const c of details?.changes ?? []) {
    const item = slip.items.find((i) => i.selectionId === c.selectionId);
    if (item) {
      if (item.odds !== c.odds) item.prevOdds = item.prevOdds ?? item.odds;
      item.odds = c.odds;
      item.available = c.available;
    }
  }
}

async function place(forceAccept = false) {
  if (busy) return;
  busy = true;
  error = null;
  render();
  const accept = forceAccept || slip.acceptChanges;
  let placed = 0;
  try {
    if (slip.mode === 'multiple') {
      await placeOne('multiple', slip.stake, slip.items, accept);
      placed = 1;
      slip.items = [];
    } else {
      for (const item of [...slip.items]) {
        await placeOne('single', slip.stakes[item.selectionId] ?? slip.stake, [item], accept);
        placed++;
        slip.items = slip.items.filter((i) => i.selectionId !== item.selectionId);
        delete slip.stakes[item.selectionId];
      }
    }
  } catch (err) {
    if (err instanceof ApiError && err.code === 'ODDS_CHANGED') {
      applyChanges(err.details);
      error = { text: t('slip.oddsChanged'), oddsChanged: true };
    } else {
      error = { text: errorText(err) };
    }
  } finally {
    busy = false;
    if (placed) {
      toast(placed > 1 ? t('slip.placedMany', { n: placed }) : t('slip.placed'), 'success');
      emit('bets:changed');
    }
    for (const i of slip.items) if (!error?.oddsChanged) i.prevOdds = null;
    if (slip.items.length < 2) slip.mode = 'single';
    changed();
  }
}

const clampStake = (v) => Math.max(0, Math.min(100_000_000, Math.trunc(Number(v) || 0)));

export function mountSlip(el) {
  root = el;
  on(root, 'click', '[data-act]', (e, btn) => {
    const act = btn.dataset.act;
    if (act === 'remove') {
      slip.items = slip.items.filter((i) => i.selectionId !== Number(btn.dataset.id));
      error = null;
      if (slip.items.length < 2) slip.mode = 'single';
      changed();
    } else if (act === 'clear') {
      slip.items = [];
      slip.mode = 'single';
      error = null;
      changed();
    } else if (act === 'mode') {
      slip.mode = btn.dataset.mode;
      error = null;
      changed();
    } else if (act === 'quick') {
      slip.stake = Number(btn.dataset.v);
      if (slip.mode === 'single') slip.stakes = {};
      changed();
    } else if (act === 'place') {
      place(false);
    } else if (act === 'accept-place') {
      place(true);
    } else if (act === 'close') {
      document.body.classList.remove('slip-open');
    }
  });
  on(root, 'change', '[data-act]', (e, input) => {
    const act = input.dataset.act;
    if (act === 'accept') {
      slip.acceptChanges = input.checked;
      save();
    } else if (act === 'stake') {
      slip.stake = clampStake(input.value);
      slip.stakes = {}; // the main field sets every single's stake
      changed();
    } else if (act === 'stake-one') {
      slip.stakes[Number(input.dataset.id)] = clampStake(input.value);
      changed();
    }
  });
  onStore('ws:odds', ({ changes }) => {
    for (const c of changes) if (has(c.s)) updateSelection(c.s, c.o, c.a);
  });
  onStore('ws:market:status', ({ statuses }) => {
    for (const st of statuses) updateMarket(st.marketId, st.status === 'open');
  });
  onStore('user', render);
  onLangChange(render);
  syncRooms();
  render();
}
