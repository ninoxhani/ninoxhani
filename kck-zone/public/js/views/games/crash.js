// KÇK Rocket: shared rounds over Socket.IO. The client only draws; the server decides everything.
import { html, mount, on, $ } from '../../dom.js';
import { t, errorText, onLangChange } from '../../i18n.js';
import { post, get, newKey } from '../../api.js';
import { state, serverNow, on as onStore } from '../../store.js';
import { sub, emitWithAck } from '../../socket.js';
import { money, countdown } from '../../format.js';
import { toast } from '../../ui.js';
import { rulesPanel, loginHref, mult2 } from './common.js';

const GROWTH = 0.00006;
const multAt = (ms) => Math.floor(100 * Math.exp(GROWTH * Math.max(0, ms)) + 1e-9);

export async function crashView(container) {
  let s = await get('/api/games/crash/state');
  const slots = {
    1: { stake: 100, auto: '' },
    2: { stake: 100, auto: '2.00' },
  };
  let raf = 0;

  const myBet = (slot) => s.myBets.find((b) => b.slot === slot);
  const phase = () => s.round?.phase ?? 'waiting';

  async function refresh() {
    try {
      s = await get('/api/games/crash/state');
    } catch {
      /* keep */
    }
    render();
  }

  function slotPanel(n) {
    const b = myBet(n);
    const ph = phase();
    let action;
    if (!state.user) action = html`<a class="btn btn--primary btn--block btn--lg" href="${loginHref()}" data-link>${t('game.loginToPlay')}</a>`;
    else if (b && b.status === 'active' && ph === 'running') {
      const [before, after] = t('crash.cashout', { amount: '\u0000' }).split('\u0000');
      action = html`<button type="button" class="btn btn--cash btn--block btn--lg" data-cashout="${n}">${before}<span data-live-pay="${n}">${money(b.stake)}</span>${after ?? ''}</button>`;
    } else if (b && b.status === 'active') action = html`<button type="button" class="btn btn--ghost btn--block btn--lg" disabled>${t('crash.placed')}</button>`;
    else if (b && b.status === 'won') action = html`<div class="win crash__done">${t('crash.cashedOut', { m: mult2(b.multiplier / 100), amount: money(b.payout) })}</div>`;
    else if (b && b.status === 'lost') action = html`<div class="loss crash__done">${t('crash.lost')}</div>`;
    else if (ph === 'betting') action = html`<button type="button" class="btn btn--primary btn--block btn--lg" data-bet="${n}">${t('crash.bet')}</button>`;
    else action = html`<button type="button" class="btn btn--ghost btn--block btn--lg" disabled>${t('crash.waiting')}</button>`;
    const locked = Boolean(b) || ph !== 'betting';
    return html`<div class="card crash__slot">
      <h2 class="small">${t('crash.slot', { n })}</h2>
      <div class="crash__inputs">
        <label class="field"><span>${t('game.stake')}</span>
          <input type="number" inputmode="numeric" min="1" step="1" value="${slots[n].stake}" data-slot-stake="${n}" ${locked ? 'disabled' : ''}></label>
        <label class="field"><span>${t('crash.auto')}</span>
          <input type="number" inputmode="decimal" min="1.01" step="0.01" placeholder="—" value="${slots[n].auto}" data-slot-auto="${n}" ${locked ? 'disabled' : ''}></label>
      </div>
      ${action}
    </div>`;
  }

  function render() {
    const ph = phase();
    mount(
      container,
      html`<div class="page page--wide">
        <a class="back" href="/casino" data-link>← ${t('casino.title')}</a>
        <div class="page__head"><h1>${t('casino.crash')}</h1><span class="muted small">${t('game.houseEdge', { edge: '3.00%' })}</span></div>
        <div class="crash">
          <div class="crash__history" aria-label="${t('crash.history')}">
            ${s.history.map((h) => html`<span class="pill ${h.crashPoint >= 200 ? 'pill--win' : h.crashPoint < 120 ? 'pill--loss' : ''}">${mult2(h.crashPoint)}</span>`)}
          </div>
          <div class="crash__stage card">
            <canvas class="crash__canvas" width="900" height="420" aria-hidden="true" data-canvas></canvas>
            <div class="crash__overlay" aria-live="polite">
              <div class="crash__mult ${ph === 'crashed' ? 'is-crashed' : ''}" data-mult>${ph === 'crashed' && s.round?.crashPoint ? mult2(s.round.crashPoint) : '1.00x'}</div>
              <div class="crash__phase" data-phase>${ph === 'betting' ? t('crash.betting', { t: countdown(s.round.bettingEndsAt - serverNow()) }) : ph === 'running' ? t('crash.flying') : ph === 'crashed' ? t('crash.crashed', { m: mult2(s.round.crashPoint) }) : t('crash.waiting')}</div>
            </div>
          </div>
          <div class="crash__slots">${slotPanel(1)}${slotPanel(2)}</div>
          <section class="card crash__players">
            <h2>${t('crash.players')} <span class="badge">${s.players.length}</span></h2>
            <ul>
              ${s.players.map((p) => html`<li class="${p.status === 'won' ? 'win' : p.status === 'lost' ? 'loss' : ''}${p.mine ? ' is-mine' : ''}">
                <span>${p.username}${p.slot === 2 ? ' (2)' : ''}</span><span>${money(p.amount)}</span>
                <span>${p.status === 'won' ? `${mult2(p.multiplier)} · +${money(p.payout)}` : p.status === 'lost' ? '—' : '…'}</span></li>`)}
            </ul>
          </section>
        </div>
        ${rulesPanel('crash.rules', html`<p class="small muted">${t('fair.commitment')}: <code class="mono">${s.commitment}</code></p><a href="/fair" data-link>${t('game.fairLink')}</a>`)}
      </div>`,
    );
  }

  // ── drawing (requestAnimationFrame) ──
  function frame() {
    raf = requestAnimationFrame(frame);
    const canvas = $('[data-canvas]', container);
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const W = canvas.width;
    const H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    const ph = phase();
    const now = serverNow();
    let elapsed = 0;
    let m = 100;
    if (ph === 'running') {
      elapsed = now - s.round.startedAt;
      m = multAt(elapsed);
    } else if (ph === 'crashed' && s.round?.crashPoint) {
      m = s.round.crashPoint;
      elapsed = Math.log(m / 100) / GROWTH;
    }
    // Axes scale grows with the flight.
    const tMax = Math.max(8000, elapsed * 1.15);
    const mMax = Math.max(2, (m / 100) * 1.2);
    const x = (ms) => 40 + (ms / tMax) * (W - 60);
    const y = (mult) => H - 30 - ((mult - 1) / (mMax - 1)) * (H - 60);
    ctx.strokeStyle = 'rgba(138,152,191,.18)';
    ctx.lineWidth = 1;
    for (let i = 1; i <= 4; i++) {
      const yy = 30 + ((H - 60) * (i - 1)) / 4;
      ctx.beginPath();
      ctx.moveTo(40, yy);
      ctx.lineTo(W - 20, yy);
      ctx.stroke();
    }
    if (ph === 'running' || ph === 'crashed') {
      const grad = ctx.createLinearGradient(0, 0, W, 0);
      grad.addColorStop(0, '#2F80FF');
      grad.addColorStop(1, ph === 'crashed' ? '#EF4444' : '#00E5FF');
      ctx.strokeStyle = grad;
      ctx.lineWidth = 4;
      ctx.beginPath();
      for (let ms = 0; ms <= elapsed; ms += Math.max(16, elapsed / 200)) ctx.lineTo(x(ms), y(Math.exp(GROWTH * ms)));
      ctx.lineTo(x(elapsed), y(m / 100));
      ctx.stroke();
      // Rocket
      ctx.fillStyle = ph === 'crashed' ? '#EF4444' : '#E8EEFF';
      ctx.beginPath();
      ctx.arc(x(elapsed), y(m / 100), ph === 'crashed' ? 10 : 7, 0, Math.PI * 2);
      ctx.fill();
      if (ph === 'running') {
        ctx.shadowColor = '#00E5FF';
        ctx.shadowBlur = 18;
        ctx.fill();
        ctx.shadowBlur = 0;
      }
    }
    const multEl = $('[data-mult]', container);
    if (multEl && ph === 'running') multEl.textContent = mult2(m);
    if (ph === 'running') {
      for (const n of [1, 2]) {
        const el = $(`[data-live-pay="${n}"]`, container);
        const b = myBet(n);
        if (el && b) el.textContent = money(Math.floor((b.stake * m) / 100));
      }
    }
    const phaseEl = $('[data-phase]', container);
    if (phaseEl && ph === 'betting') phaseEl.textContent = t('crash.betting', { t: countdown(s.round.bettingEndsAt - now) });
  }

  async function placeBet(n) {
    const stake = Math.trunc(Number($(`[data-slot-stake="${n}"]`, container).value) || 0);
    const autoRaw = $(`[data-slot-auto="${n}"]`, container).value.trim();
    slots[n] = { stake, auto: autoRaw };
    const auto = autoRaw ? Math.round(Number(autoRaw) * 100) : null;
    try {
      await post('/api/games/crash/bet', { slot: n, amount: stake, autoCashout: auto, idempotencyKey: newKey() });
      await refresh();
    } catch (err) {
      toast(errorText(err), 'error');
    }
  }

  async function cashout(n) {
    try {
      const res = await emitWithAck('crash:cashout', { slot: n }, 3000).catch(() => null);
      if (res && !res.ok) throw Object.assign(new Error(res.code), { code: res.code });
      if (!res) await post('/api/games/crash/cashout', { slot: n });
    } catch (err) {
      toast(errorText(err), 'error');
    }
    await refresh();
  }

  render();
  frame();
  const offs = [
    sub('crash'),
    on(container, 'click', '[data-bet]', (e, b) => placeBet(Number(b.dataset.bet))),
    on(container, 'click', '[data-cashout]', (e, b) => cashout(Number(b.dataset.cashout))),
    onStore('ws:crash:betting', refresh),
    onStore('ws:crash:start', (e) => {
      if (s.round && s.round.id === e.roundId) {
        s.round.phase = 'running';
        s.round.startedAt = e.startedAt;
        render();
      } else refresh();
    }),
    onStore('ws:crash:bet', refresh),
    onStore('ws:crash:cashout', refresh),
    onStore('ws:crash:end', refresh),
    onStore('socket', ({ connected }) => connected && refresh()),
    onLangChange(render),
  ];
  return () => {
    cancelAnimationFrame(raf);
    offs.forEach((o) => o());
  };
}
