// /fair — seeds, rotation, and an in-browser verifier for every game (Web Crypto, no server trust needed).
import { html, mount, on, $ } from '../dom.js';
import { t, errorText, onLangChange } from '../i18n.js';
import { get, post, put } from '../api.js';
import { state } from '../store.js';
import { toast } from '../ui.js';
import * as F from '../fair/core.js';

export async function fairView(container, { query }) {
  let seed = null;
  let revealed = null;
  let crashInfo = { commitment: '', salt: '', rounds: [] };
  const form = {
    game: query.get('game') || 'dice',
    serverSeed: query.get('serverSeed') || '',
    clientSeed: query.get('clientSeed') || '',
    nonce: query.get('nonce') || '0',
    mines: query.get('mines') || '3',
    hash: '',
  };
  let verifyOut = null;
  let crashOut = null;

  async function load() {
    if (state.user) {
      try {
        seed = await get('/api/fair/seed');
      } catch {
        seed = null;
      }
    }
    try {
      crashInfo = await get('/api/fair/crash');
    } catch {
      /* ignore */
    }
  }

  function render() {
    mount(
      container,
      html`<div class="page page--narrow fair">
        <div class="page__head"><h1>${t('fair.title')}</h1></div>
        <section class="card">
          <p>${t('fair.intro')}</p>
          <p class="muted small mono-wrap">${t('fair.how')}</p>
        </section>

        <section class="card">
          <h2>${t('fair.yourSeeds')}</h2>
          ${seed
            ? html`<dl class="kv kv--mono">
                <div><dt>${t('game.serverSeedHash')}</dt><dd>${seed.serverSeedHash}</dd></div>
                <div><dt>${t('game.clientSeed')}</dt><dd>${seed.clientSeed}</dd></div>
                <div><dt>${t('game.nonce')}</dt><dd>${seed.nonce}</dd></div>
              </dl>
              <form class="inline-form" data-client novalidate>
                <label class="field"><span>${t('game.clientSeed')}</span><input name="clientSeed" maxlength="64" pattern="[A-Za-z0-9_-]+" value="${seed.clientSeed}"></label>
                <button class="btn btn--ghost" type="submit">${t('fair.saveClient')}</button>
              </form>
              <button type="button" class="btn btn--primary" data-rotate>${t('fair.rotate')}</button>
              ${revealed
                ? html`<div class="alert alert--warn mono-wrap">
                    <div><b>${t('fair.previous')}</b></div>
                    <div>${t('fair.serverSeed')}: <code>${revealed.serverSeed}</code></div>
                    <div>${t('game.serverSeedHash')}: <code>${revealed.serverSeedHash}</code></div>
                    <div>${t('game.clientSeed')}: <code>${revealed.clientSeed}</code> · ${t('game.nonce')}: ${revealed.nonce}</div>
                  </div>`
                : ''}`
            : html`<p class="muted">${t('fair.loginForSeeds')}</p>`}
        </section>

        <section class="card">
          <h2>${t('fair.verifyTitle')}</h2>
          <form data-verify novalidate>
            <label class="field"><span>${t('fair.game')}</span>
              <select name="game">${['dice', 'roulette', 'mines'].map((g) => html`<option value="${g}" ${form.game === g ? 'selected' : ''}>${t(`casino.${g}`)}</option>`)}</select></label>
            <label class="field"><span>${t('fair.serverSeed')}</span><input name="serverSeed" value="${form.serverSeed}" autocomplete="off" spellcheck="false"></label>
            <label class="field"><span>${t('game.clientSeed')}</span><input name="clientSeed" value="${form.clientSeed}" autocomplete="off" spellcheck="false"></label>
            <div class="row2">
              <label class="field"><span>${t('game.nonce')}</span><input name="nonce" type="number" min="0" value="${form.nonce}"></label>
              <label class="field"><span>${t('fair.mines')}</span><input name="mines" type="number" min="1" max="24" value="${form.mines}"></label>
            </div>
            <button class="btn btn--primary" type="submit">${t('game.verify')}</button>
          </form>
          ${verifyOut ? html`<div class="verify-out mono-wrap" role="status">${verifyOut}</div>` : ''}
        </section>

        <section class="card">
          <h2>${t('fair.crashTitle')}</h2>
          <dl class="kv kv--mono"><div><dt>${t('fair.commitment')}</dt><dd>${crashInfo.commitment}</dd></div></dl>
          <form data-crash novalidate>
            <label class="field"><span>${t('fair.roundHash')}</span><input name="hash" value="${form.hash}" autocomplete="off" spellcheck="false"></label>
            <button class="btn btn--primary" type="submit">${t('game.verify')}</button>
          </form>
          ${crashOut ? html`<div class="verify-out mono-wrap" role="status">${crashOut}</div>` : ''}
          <ul class="fair-rounds">
            ${crashInfo.rounds.slice(0, 15).map((r) => html`<li><button type="button" class="link" data-crash-round="${r.hash}">#${r.id} · ${(r.crashPoint / 100).toFixed(2)}x</button></li>`)}
          </ul>
        </section>
      </div>`,
    );
  }

  async function verify(f) {
    const nonce = Number(f.nonce);
    const fl = await F.floats(f.serverSeed.trim(), f.clientSeed.trim(), nonce, 24);
    const hash = await F.sha256Hex(f.serverSeed.trim());
    let result = '';
    if (f.game === 'dice') result = `${(F.diceRoll(fl[0]) / 100).toFixed(2)}`;
    else if (f.game === 'roulette') result = `${F.rouletteNumber(fl[0])}`;
    else result = t('fair.positions', { list: F.minePositions(fl, Number(f.mines)).map((c) => c + 1).join(', ') });
    return html`<div><b>${t('fair.result')}:</b> ${result}</div><div>${t('fair.hashCheck')}: <code>${hash}</code></div>`;
  }

  async function verifyCrash(hash) {
    const known = crashInfo.rounds.find((r) => r.hash === hash.trim());
    const point = await F.crashPoint(hash.trim(), crashInfo.salt, known?.edgeBp ?? 300);
    const prev = await F.sha256Hex(hash.trim());
    const prevRound = known ? crashInfo.rounds.find((r) => r.chainIdx === known.chainIdx - 1) : null;
    const chainOk = known && (known.chainIdx === 1 ? prev === crashInfo.commitment : prevRound ? prev === prevRound.hash : null);
    return html`<div><b>${t('fair.result')}:</b> ${(point / 100).toFixed(2)}x ${known ? (point === known.crashPoint ? t('fair.ok') : t('fair.bad')) : ''}</div>
      <div>sha256 → <code>${prev}</code></div>
      ${chainOk === true ? html`<div class="win">${t('fair.chainOk')}</div>` : chainOk === false ? html`<div class="loss">${t('fair.bad')}</div>` : ''}`;
  }

  await load();
  render();
  const read = (formEl) => Object.fromEntries(new FormData(formEl).entries());
  const offs = [
    on(container, 'submit', '[data-verify]', async (e, f) => {
      e.preventDefault();
      Object.assign(form, read(f));
      verifyOut = await verify(form);
      render();
    }),
    on(container, 'submit', '[data-crash]', async (e, f) => {
      e.preventDefault();
      form.hash = read(f).hash;
      crashOut = await verifyCrash(form.hash);
      render();
    }),
    on(container, 'click', '[data-crash-round]', async (e, b) => {
      form.hash = b.dataset.crashRound;
      crashOut = await verifyCrash(form.hash);
      render();
    }),
    on(container, 'click', '[data-rotate]', async () => {
      try {
        const res = await post('/api/fair/rotate');
        revealed = res.previous;
        seed = { ...res.next };
        Object.assign(form, { serverSeed: revealed.serverSeed, clientSeed: revealed.clientSeed, nonce: String(Math.max(0, revealed.nonce - 1)) });
        toast(t('fair.rotated'), 'success');
        render();
      } catch (err) {
        toast(errorText(err), 'error');
      }
    }),
    on(container, 'submit', '[data-client]', async (e, f) => {
      e.preventDefault();
      try {
        const res = await put('/api/fair/client-seed', { clientSeed: read(f).clientSeed.trim() });
        revealed = res.previous;
        seed = { ...res.next };
        toast(t('fair.rotated'), 'success');
        render();
      } catch (err) {
        toast(errorText(err), 'error');
      }
    }),
    onLangChange(render),
  ];
  return () => offs.forEach((o) => o());
}
