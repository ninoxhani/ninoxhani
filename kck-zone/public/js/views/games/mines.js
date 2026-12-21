// Mines: 5×5 board; mine positions stay on the server until the round ends.
import { html, mount, on, $ } from '../../dom.js';
import { t, errorText, onLangChange } from '../../i18n.js';
import { post, get, newKey } from '../../api.js';
import { state } from '../../store.js';
import { money } from '../../format.js';
import { toast } from '../../ui.js';
import { loadGameInfo, loadSeed, stakeControl, bindStakeOps, fairPanel, rulesPanel, loginHref, mult4 } from './common.js';

export async function minesView(container) {
  const info = await loadGameInfo();
  const edge = info.games?.mines?.edge ?? 0.01;
  let seed = await loadSeed();
  let stake = 100;
  let mines = 3;
  let round = null; // active or last finished round
  let busy = false;
  if (state.user) {
    try {
      round = (await get('/api/games/mines/active')).round;
    } catch {
      /* ignore */
    }
  }

  const active = () => round && round.status === 'active';
  const revealed = () => new Set(round?.result?.revealed ?? []);
  const minesSet = () => new Set(round?.result?.positions ?? []);

  function render() {
    const rv = revealed();
    const ms = minesSet();
    const picks = rv.size;
    const currentPayout = active() && picks ? Math.floor((round.stake * round.multiplier) / 10000) : 0;
    mount(
      container,
      html`<div class="page">
        <a class="back" href="/casino" data-link>← ${t('casino.title')}</a>
        <div class="page__head"><h1>${t('casino.mines')}</h1><span class="muted small">${t('game.houseEdge', { edge: `${(edge * 100).toFixed(2)}%` })}</span></div>
        <div class="game">
          <div class="game__panel card">
            ${active()
              ? html`<dl class="kv">
                  <div><dt>${t('game.stake')}</dt><dd>${money(round.stake)}</dd></div>
                  <div><dt>${t('mines.count')}</dt><dd>${round.result.mines}</dd></div>
                  <div><dt>${t('game.multiplier')}</dt><dd>${picks ? mult4(round.multiplier) : '1.00x'}</dd></div>
                  <div><dt>${t('mines.nextLabel')}</dt><dd>${mult4(round.result.nextMultiplier)}</dd></div>
                </dl>
                <button type="button" class="btn btn--primary btn--block btn--lg" data-cashout ${picks && !busy ? '' : 'disabled'}>
                  ${picks ? t('mines.cashout', { amount: money(currentPayout) }) : t('mines.pickCell')}
                </button>`
              : html`<form data-start novalidate>
                  ${stakeControl(stake)}
                  <label class="field"><span>${t('mines.count')}</span>
                    <select data-mines>${Array.from({ length: 24 }, (_, i) => i + 1).map((n) => html`<option value="${n}" ${n === mines ? 'selected' : ''}>${n}</option>`)}</select>
                  </label>
                  ${state.user
                    ? html`<button class="btn btn--primary btn--block btn--lg" type="submit" ${busy ? 'disabled' : ''}>${t('mines.start')}</button>`
                    : html`<a class="btn btn--primary btn--block btn--lg" href="${loginHref()}" data-link>${t('game.loginToPlay')}</a>`}
                </form>
                ${round && round.status !== 'active'
                  ? html`<p class="${round.status === 'won' ? 'win' : 'loss'} mines__msg" role="status">${round.status === 'won' ? t('game.win', { amount: money(round.payout) }) : t('mines.boom')}</p>`
                  : ''}`}
          </div>
          <section class="game__stage card">
            <div class="mines${active() ? ' is-active' : ''}" role="grid" aria-label="${t('casino.mines')}">
              ${Array.from({ length: 25 }, (_, i) => {
                const isRevealed = rv.has(i);
                const isMine = ms.has(i);
                const finished = round && !active();
                const cls = isRevealed ? (isMine ? 'is-mine is-hit' : 'is-gem') : finished && isMine ? 'is-mine' : finished ? 'is-dim' : '';
                return html`<button type="button" class="mines__cell ${cls}" data-cell="${i}" role="gridcell"
                  aria-label="${t('mines.cell', { n: i + 1 })}" ${active() && !isRevealed && !busy ? '' : 'disabled'}>
                  <span aria-hidden="true">${isRevealed || (finished && isMine) ? (isMine ? '✹' : '◆') : ''}</span>
                </button>`;
              })}
            </div>
          </section>
        </div>
        ${rulesPanel('mines.rules')}
        ${fairPanel(seed)}
      </div>`,
    );
  }

  async function call(fn) {
    if (busy) return;
    busy = true;
    render();
    try {
      round = (await fn()).round;
      if (round.status === 'won') toast(t('game.win', { amount: money(round.payout) }), 'success', 2500);
    } catch (err) {
      toast(errorText(err), 'error');
    } finally {
      busy = false;
      render();
    }
  }

  render();
  bindStakeOps(container, () => info.maxStake);
  const offs = [
    on(container, 'submit', '[data-start]', (e) => {
      e.preventDefault();
      call(async () => {
        const r = await post('/api/games/mines/start', { stake, mines, idempotencyKey: newKey() });
        seed = seed ? { ...seed, nonce: seed.nonce + 1 } : seed;
        return r;
      });
    }),
    on(container, 'click', '[data-cell]', (e, b) => call(() => post('/api/games/mines/reveal', { roundId: round.id, cell: Number(b.dataset.cell) }))),
    on(container, 'click', '[data-cashout]', () => call(() => post('/api/games/mines/cashout', { roundId: round.id }))),
    on(container, 'change', '[data-mines]', (e, s) => (mines = Number(s.value))),
    on(container, 'input', '[data-stake]', (e, el) => (stake = Math.max(0, Math.trunc(Number(el.value) || 0)))),
    onLangChange(render),
  ];
  return () => offs.forEach((o) => o());
}
