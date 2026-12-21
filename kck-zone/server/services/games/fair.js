// Provably fair, server side. Same formulas as public/js/fair/core.js (a test checks they agree).
import crypto from 'node:crypto';
import { badRequest, conflict } from '../../lib/errors.js';

export const sha256Hex = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');
const hmac = (key, msg) => crypto.createHmac('sha256', Buffer.from(key, 'utf8')).update(msg, 'utf8').digest();
const toFloat = (b, i) => b[i] / 256 + b[i + 1] / 256 ** 2 + b[i + 2] / 256 ** 3 + b[i + 3] / 256 ** 4;

export function floats(serverSeed, clientSeed, nonce, count) {
  const out = [];
  for (let cursor = 0; out.length < count; cursor++) {
    const b = hmac(serverSeed, `${clientSeed}:${nonce}:${cursor}`);
    for (let i = 0; i < 32 && out.length < count; i += 4) out.push(toFloat(b, i));
  }
  return out;
}

export const diceRoll = (f) => Math.floor(f * 10000);
export const rouletteNumber = (f) => Math.floor(f * 37);
export function minePositions(fl, mines) {
  const cells = Array.from({ length: 25 }, (_, i) => i);
  for (let i = 24, k = 0; i >= 1; i--, k++) {
    const j = Math.floor(fl[k] * (i + 1));
    [cells[i], cells[j]] = [cells[j], cells[i]];
  }
  return cells.slice(0, mines).sort((a, b) => a - b);
}

export const MAX_CRASH = 1_000_000;
export function crashFromU(u, edgeBp) {
  const c = Math.floor((10000 - edgeBp) / (100 * (1 - u)));
  return Math.min(MAX_CRASH, Math.max(100, c));
}
export function crashPoint(roundHash, salt, edgeBp) {
  const u = parseInt(hmac(roundHash, salt).toString('hex').slice(0, 13), 16) / 2 ** 52;
  return crashFromU(u, edgeBp);
}
export const CRASH_GROWTH = 0.00006;
export const crashMultiplierAt = (ms) => Math.floor(100 * Math.exp(CRASH_GROWTH * Math.max(0, ms)) + 1e-9);
export const crashTimeFor = (hundredths) => Math.log(hundredths / 100) / CRASH_GROWTH;

export const clientSeedSchema = /^[A-Za-z0-9_-]{1,64}$/;
const newServerSeed = () => crypto.randomBytes(32).toString('hex');
const newClientSeed = () => crypto.randomBytes(8).toString('hex');

/** Per-user seed pairs (user_seeds). All functions that write must run inside tx(). */
export function createFairService({ db, tx, clock }) {
  const q = {
    active: db.prepare("SELECT * FROM user_seeds WHERE user_id = ? AND status = 'active'"),
    insert: db.prepare(
      `INSERT INTO user_seeds (user_id, server_seed, server_seed_hash, client_seed, nonce, status, created_at)
       VALUES (?, ?, ?, ?, 0, 'active', ?) RETURNING *`,
    ),
    bump: db.prepare('UPDATE user_seeds SET nonce = nonce + 1 WHERE id = ? RETURNING nonce'),
    reveal: db.prepare("UPDATE user_seeds SET status = 'revealed', revealed_at = ? WHERE id = ? AND status = 'active'"),
    fillRounds: db.prepare('UPDATE game_rounds SET server_seed = ? WHERE user_seed_id = ?'),
    activeMines: db.prepare("SELECT COUNT(*) FROM game_rounds WHERE user_id = ? AND game = 'mines' AND status = 'active'"),
  };

  function ensureActive(userId) {
    const existing = q.active.get(userId);
    if (existing) return existing;
    const seed = newServerSeed();
    return q.insert.get(userId, seed, sha256Hex(seed), newClientSeed(), clock.now());
  }

  /** Reserve the next nonce of the active pair for a new round (inside tx). */
  function nextRound(userId) {
    const seed = ensureActive(userId);
    const nonce = seed.nonce;
    q.bump.run(seed.id);
    return { seed, nonce };
  }

  function publicSeed(userId) {
    const s = tx(() => ensureActive(userId));
    return { serverSeedHash: s.server_seed_hash, clientSeed: s.client_seed, nonce: s.nonce };
  }

  /** Reveal the current server seed and start a new pair (optionally with a new client seed). */
  function rotate(userId, clientSeed) {
    if (clientSeed !== undefined && !clientSeedSchema.test(clientSeed)) {
      throw badRequest('VALIDATION_ERROR', 'Client seed: 1–64 letters, digits, _ or -');
    }
    return tx(() => {
      if (q.activeMines.pluck().get(userId) > 0) throw conflict('MINES_ACTIVE', 'Finish your Mines round first');
      const prev = ensureActive(userId);
      q.reveal.run(clock.now(), prev.id);
      q.fillRounds.run(prev.server_seed, prev.id);
      const s = newServerSeed();
      const next = q.insert.get(userId, s, sha256Hex(s), clientSeed ?? prev.client_seed, clock.now());
      return {
        previous: { serverSeed: prev.server_seed, serverSeedHash: prev.server_seed_hash, clientSeed: prev.client_seed, nonce: prev.nonce },
        next: { serverSeedHash: next.server_seed_hash, clientSeed: next.client_seed, nonce: 0 },
      };
    });
  }

  return { ensureActive, nextRound, publicSeed, rotate };
}
