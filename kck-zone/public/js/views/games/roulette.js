// European roulette: chips on a standard board; the server decides the number before the animation.
import { html, mount, on, $ } from '../../dom.js';
import { t, errorText, onLangChange } from '../../i18n.js';
import { post, get, newKey } from '../../api.js';
import { state } from '../../store.js';
import { money } from '../../format.js';
import { toast } from '../../ui.js';
import { loadSeed, fairPanel, rulesPanel, loginHref } from './common.js';

const RED = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);
const CHIPS = [10, 50, 100, 500, 1000];
const SIZE = { straight: 1, split: 2, street: 3, corner: 4, line: 6 };
const key = (nums) => [...nums].sort((a, b) => a - b).join('-');
const LEGAL = (() => {
  const L = { split: new Set(), street: new Set(), corner: new Set(), line: new Set() };
  for (let n = 1; n <= 36; n++) {
    if (n % 3 !== 0) L.split.add(key([n, n + 1]));
    if (n <= 33) L.split.add(key([n, n + 3]));
  }
  [1, 2, 3].forEach((n) => L.split.add(key([0, n])));
  for (let n = 1; n <= 34; n += 3) L.street.add(key([n, n + 1, n + 2]));
  L.street.add(key([0, 1, 2]));
  L.street.add(key([0, 2, 3]));
  for (let n = 1; n <= 32; n++) if (n % 3 !== 0) L.corner.add(key([n, n + 1, n + 3, n + 4]));
  L.corner.add(key([0, 1, 2, 3]));
  for (let n = 1; n <= 31; n += 3) L.line.add(key([n, n + 1, n + 2, n + 3, n + 4, n + 5]));
  return L;
})();
const color = (n) => (n === 0 ? 'green' : RED.has(n) ? 'red' : 'black');
const betId = (b) => `${b.kind}:${b.numbers ? key(b.numbers) : b.value ?? ''}`;

export async function rouletteView(container) {
  let seed = await loadSeed();
  let chip = 50;
  let mode = 'straight';
  let picking = [];
  let bets = [];
  const historyStack = [];
  let last = null;
  let spinning = false;
  let recent = [];
  try {
    recent = (await get('/api/games/roulette/recent')).items.map((r) => r.result.number);
  } catch {
    /* ignore */
  }

  const total = () => bets.reduce((s, b) => s + b.amount, 0);
  const amountOn = (id) => bets.find((b) => betId(b) === id)?.amount ?? 0;

  function addBet(bet) {
    historyStack.push(JSON.stringify(bets));
    const id = betId(bet);
    const existing = bets.find((b) => betId(b) === id);
    if (existing) existing.amount += chip;
    else bets.push({ ...bet, amount: chip });
    render();
  }

  const cell = (n) => {
    const amt = amountOn(`straight:${n}`);
    return html`<button type="button" class="rl-num rl-${color(n)}${picking.includes(n) ? ' is-picking' : ''}${last?.result?.number === n && !spinning ? ' is-hit' : ''}"
      data-num="${n}" aria-label="${n}${amt ? `, ${amt}` : ''}">${n}${amt ? html`<span class="rl-chip">${amt}</span>` : ''}</button>`;
  };
  const outside = (kind, label, value) => {
    const amt = amountOn(`${kind}:${value ?? ''}`);
    return html`<button type="button" class="rl-out${kind === 'red' ? ' rl-red' : kind === 'black' ? ' rl-black' : ''}" data-out="${kind}" ${value ? html`data-value="${value}"` : ''}>${label}${amt ? html`<span class="rl-chip">${amt}</span>` : ''}</button>`;
  };

  function render() {
    const rows = [3, 2, 1].map((r) => Array.from({ length: 12 }, (_, c) => c * 3 + r));
    mount(
      container,
      html`<div class="page">
        <a class="back" href="/casino" data-link>← ${t('casino.title')}</a>
        <div class="page__head"><h1>${t('casino.roulette')}</h1><span class="muted small">${t('game.houseEdge', { edge: '2.70%' })}</span></div>
        <div class="card rl-top">
          <div class="rl-wheel${spinning ? ' is-spinning' : ''}" aria-live="polite">
            <span class="rl-ball rl-${last && !spinning ? color(last.result.number) : 'idle'}" data-ball>${last && !spinning ? last.result.number : '?'}</span>
          </div>
          <div class="rl-recent" aria-label="${t('game.lastResults')}">
            ${recent.slice(0, 14).map((n) => html`<span class="rl-dot rl-${color(n)}">${n}</span>`)}
          </div>
        </div>
        <div class="card rl-controls">
          <div class="rl-chips" role="radiogroup" aria-label="${t('roulette.chip')}">
            ${CHIPS.map((c) => html`<button type="button" role="radio" aria-checked="${chip === c}" class="rl-chipbtn${chip === c ? ' is-active' : ''}" data-chip="${c}">${c}</button>`)}
          </div>
          <label class="field rl-mode"><span>${t('roulette.mode')}</span>
            <select data-mode>
              ${Object.keys(SIZE).map((m) => html`<option value="${m}" ${m === mode ? 'selected' : ''}>${t(`roulette.mode.${m}`)}</option>`)}
            </select>
          </label>
          ${mode !== 'straight' ? html`<p class="muted small">${t('roulette.pick', { n: SIZE[mode] })} ${picking.length ? `(${picking.join(', ')})` : ''}</p>` : ''}
        </div>
        <div class="rl-board-wrap">
          <div class="rl-board">
            <button type="button" class="rl-num rl-green rl-zero${picking.includes(0) ? ' is-picking' : ''}${last?.result?.number === 0 && !spinning ? ' is-hit' : ''}" data-num="0">0${amountOn('straight:0') ? html`<span class="rl-chip">${amountOn('straight:0')}</span>` : ''}</button>
            ${rows.map((row, i) => html`<div class="rl-row">${row.map(cell)}${outside('column', t('roulette.column'), 3 - i)}</div>`)}
            <div class="rl-dozens">${[1, 2, 3].map((d) => outside('dozen', t('roulette.dozen', { n: d }), d))}</div>
            <div class="rl-even">
              ${outside('low', t('roulette.low'))}${outside('even', t('roulette.even'))}${outside('red', t('roulette.red'))}
              ${outside('black', t('roulette.black'))}${outside('odd', t('roulette.odd'))}${outside('high', t('roulette.high'))}
            </div>
          </div>
        </div>
        ${bets.some((b) => !['straight', 'dozen', 'column', 'red', 'black', 'odd', 'even', 'low', 'high'].includes(b.kind))
          ? html`<ul class="rl-groups">${bets.filter((b) => b.numbers && b.kind !== 'straight').map((b) => html`<li>${t(`roulette.mode.${b.kind}`)} ${b.numbers.join('-')}: <b>${b.amount}</b></li>`)}</ul>`
          : ''}
        <div class="card rl-actions">
          <div>${t('roulette.totalBet')}: <b>${money(total())}</b></div>
          ${last && !spinning ? html`<div class="${last.payout > 0 ? 'win' : 'muted'}">${t('roulette.result', { n: last.result.number })} · ${last.payout > 0 ? t('game.win', { amount: money(last.payout) }) : t('game.lose')}</div>` : ''}
          <div class="rl-buttons">
            <button type="button" class="btn btn--ghost" data-undo ${historyStack.length && !spinning ? '' : 'disabled'}>${t('roulette.undo')}</button>
            <button type="button" class="btn btn--ghost" data-clear ${bets.length && !spinning ? '' : 'disabled'}>${t('roulette.clear')}</button>
            ${state.user
              ? html`<button type="button" class="btn btn--primary btn--lg" data-spin ${bets.length && !spinning ? '' : 'disabled'}>${t('roulette.spin')}</button>`
              : html`<a class="btn btn--primary btn--lg" href="${loginHref()}" data-link>${t('game.loginToPlay')}</a>`}
          </div>
        </div>
        ${rulesPanel('roulette.rules')}
        ${fairPanel(seed)}
      </div>`,
    );
  }

  function pickNumber(n) {
    if (spinning) return;
    if (mode === 'straight') return addBet({ kind: 'straight', numbers: [n] });
    if (picking.includes(n)) picking = picking.filter((x) => x !== n);
    else picking.push(n);
    if (picking.length === SIZE[mode]) {
      if (LEGAL[mode].has(key(picking))) addBet({ kind: mode, numbers: [...picking].sort((a, b) => a - b) });
      else toast(t('roulette.illegal'), 'error');
      picking = [];
    }
    render();
  }

  async function spin() {
    if (spinning || !bets.length) return;
    spinning = true;
    render();
    const started = Date.now();
    try {
      const { round } = await post('/api/games/roulette/spin', {
        bets: bets.map(({ kind, numbers, value, amount }) => ({ kind, ...(numbers ? { numbers } : {}), ...(value ? { value } : {}), amount })),
        idempotencyKey: newKey(),
      });
      await new Promise((r) => setTimeout(r, Math.max(0, 1600 - (Date.now() - started)))); // result already decided
      last = round;
      recent = [round.result.number, ...recent].slice(0, 20);
      seed = seed ? { ...seed, nonce: seed.nonce + 1 } : seed;
      if (round.payout > 0) toast(t('game.win', { amount: money(round.payout) }), 'success', 2500);
    } catch (err) {
      toast(errorText(err), 'error');
    } finally {
      spinning = false;
      render();
    }
  }

  render();
  const offs = [
    on(container, 'click', '[data-num]', (e, b) => pickNumber(Number(b.dataset.num))),
    on(container, 'click', '[data-out]', (e, b) => !spinning && addBet({ kind: b.dataset.out, ...(b.dataset.value ? { value: Number(b.dataset.value) } : {}) })),
    on(container, 'click', '[data-chip]', (e, b) => ((chip = Number(b.dataset.chip)), render())),
    on(container, 'change', '[data-mode]', (e, s) => ((mode = s.value), (picking = []), render())),
    on(container, 'click', '[data-undo]', () => ((bets = JSON.parse(historyStack.pop() ?? '[]')), render())),
    on(container, 'click', '[data-clear]', () => (historyStack.push(JSON.stringify(bets)), (bets = []), render())),
    on(container, 'click', '[data-spin]', spin),
    onLangChange(render),
  ];
  return () => offs.forEach((o) => o());
}
