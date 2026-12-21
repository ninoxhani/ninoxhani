// Dice, Roulette and Mines: server-authoritative, provably fair, every balance change through the ledger.
// Multipliers are integers in ten-thousandths (1.98x = 19800); payouts are floor(stake × mult / 10000).
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../../lib/errors.js';
import { floats, diceRoll, rouletteNumber, minePositions } from './fair.js';

const BP = 10_000n;
const edgeBp = (edge) => Math.round(edge * 10000);

// ───────────── pure game math (exported for tests) ─────────────

/** Dice: number of winning outcomes out of 10 000. */
export const diceWinCount = (target, direction) => (direction === 'under' ? target : 9999 - target);
/** Dice multiplier (ten-thousandths) = (1 − edge) × 10000 / winCount, rounded down. */
export const diceMultiplier = (count, edge) => Math.floor(((10000 - edgeBp(edge)) * 10000) / count);
export const diceWins = (roll, target, direction) => (direction === 'under' ? roll < target : roll > target);

/** Mines multiplier after `picks` safe picks: (1 − edge) × Π_{i<picks} (25 − i) / (25 − mines − i). */
export function minesMultiplier(mines, picks, edge) {
  let num = 1n;
  let den = 1n;
  for (let i = 0; i < picks; i++) {
    num *= BigInt(25 - i);
    den *= BigInt(25 - mines - i);
  }
  return Number((BigInt(10000 - edgeBp(edge)) * num) / den);
}

// Roulette (European, single zero). Every bet pays 36 / (numbers covered) including the stake.
export const RED = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const key = (nums) => [...nums].sort((x, y) => x - y).join('-');
export const LEGAL = (() => {
  const L = { straight: new Set(), split: new Set(), street: new Set(), corner: new Set(), line: new Set() };
  for (let n = 0; n <= 36; n++) L.straight.add(String(n));
  for (let n = 1; n <= 36; n++) {
    if (n % 3 !== 0) L.split.add(key([n, n + 1]));
    if (n <= 33) L.split.add(key([n, n + 3]));
  }
  for (const n of [1, 2, 3]) L.split.add(key([0, n]));
  for (let n = 1; n <= 34; n += 3) L.street.add(key([n, n + 1, n + 2]));
  L.street.add(key([0, 1, 2]));
  L.street.add(key([0, 2, 3]));
  for (let n = 1; n <= 32; n++) if (n % 3 !== 0) L.corner.add(key([n, n + 1, n + 3, n + 4]));
  L.corner.add(key([0, 1, 2, 3]));
  for (let n = 1; n <= 31; n += 3) L.line.add(key(range(n, n + 5)));
  return L;
})();
const OUTSIDE = {
  red: () => [...RED],
  black: () => range(1, 36).filter((n) => !RED.has(n)),
  odd: () => range(1, 36).filter((n) => n % 2 === 1),
  even: () => range(1, 36).filter((n) => n % 2 === 0),
  low: () => range(1, 18),
  high: () => range(19, 36),
  dozen: (v) => range(12 * (v - 1) + 1, 12 * v),
  column: (v) => range(1, 36).filter((n) => (n - v) % 3 === 0),
};
const INSIDE_SIZE = { straight: 1, split: 2, street: 3, corner: 4, line: 6 };

/** Validate one roulette bet and return the numbers it covers. Throws 400 on an illegal layout. */
export function rouletteCoverage(bet) {
  if (bet.kind in INSIDE_SIZE) {
    const nums = bet.numbers ?? [];
    if (nums.length !== INSIDE_SIZE[bet.kind] || !LEGAL[bet.kind].has(key(nums))) {
      throw badRequest('ILLEGAL_BET', `Illegal ${bet.kind} bet`, { bet });
    }
    return [...nums];
  }
  if (bet.kind === 'dozen' || bet.kind === 'column') {
    if (![1, 2, 3].includes(bet.value)) throw badRequest('ILLEGAL_BET', `Illegal ${bet.kind} bet`, { bet });
    return OUTSIDE[bet.kind](bet.value);
  }
  if (OUTSIDE[bet.kind]) return OUTSIDE[bet.kind]();
  throw badRequest('ILLEGAL_BET', 'Unknown bet kind', { bet });
}

/** Total payout of a spin for winning number `n`. */
export const roulettePayout = (bets, n) =>
  bets.reduce((sum, b) => sum + (b.coverage.includes(n) ? Math.floor((b.amount * 36) / b.coverage.length) : 0), 0);

// ───────────── service ─────────────

export function createInstantGames({ db, tx, clock, settings, ledger, fair, bus }) {
  const q = {
    byKey: db.prepare('SELECT * FROM game_rounds WHERE user_id = ? AND idempotency_key = ?'),
    insert: db.prepare(
      `INSERT INTO game_rounds (user_id, game, stake, payout, user_seed_id, server_seed_hash, client_seed, nonce,
                                state_json, status, idempotency_key, created_at)
       VALUES (@userId, @game, @stake, 0, @seedId, @hash, @clientSeed, @nonce, @state, 'active', @key, @now) RETURNING id`,
    ),
    finish: db.prepare(
      `UPDATE game_rounds SET payout = @payout, multiplier = @mult, status = @status, state_json = @state, finished_at = @now
        WHERE id = @id AND status = 'active'`,
    ),
    round: db.prepare('SELECT * FROM game_rounds WHERE id = ?'),
    activeMines: db.prepare("SELECT * FROM game_rounds WHERE user_id = ? AND game = 'mines' AND status = 'active'"),
    user: db.prepare('SELECT status FROM users WHERE id = ?'),
  };

  function gameSettings(game) {
    const g = settings.get('games')[game];
    if (!g?.enabled) throw forbidden('GAME_DISABLED', 'This game is disabled');
    return g;
  }

  function checkStake(stake) {
    const s = settings.getAll();
    if (stake < s.min_stake) throw unprocessable('STAKE_TOO_LOW', 'Stake below minimum', { min: s.min_stake });
    if (stake > s.max_stake) throw unprocessable('STAKE_TOO_HIGH', 'Stake above maximum', { max: s.max_stake });
    return s;
  }

  function checkPotential(potential, s, stake) {
    if (potential > s.max_payout) {
      throw unprocessable('MAX_PAYOUT_EXCEEDED', 'Potential win above the maximum payout', {
        maxPayout: s.max_payout,
        maxStake: Math.floor((s.max_payout * stake) / potential),
      });
    }
  }

  /** Create a round: reserve a nonce, debit the stake. Returns { round, replay }. Inside tx. */
  function openRound(userId, game, stake, idempotencyKey, state) {
    const prior = q.byKey.get(userId, idempotencyKey);
    if (prior) {
      if (prior.game !== game || prior.stake !== stake) throw conflict('IDEMPOTENCY_CONFLICT', 'Key used for a different round');
      return { round: prior, replay: true };
    }
    if (q.user.get(userId)?.status !== 'active') throw forbidden('ACCOUNT_BLOCKED', 'Account blocked');
    const { seed, nonce } = fair.nextRound(userId);
    const id = q.insert.get({
      userId,
      game,
      stake,
      seedId: seed.id,
      hash: seed.server_seed_hash,
      clientSeed: seed.client_seed,
      nonce,
      state: JSON.stringify(state),
      key: idempotencyKey,
      now: clock.now(),
    }).id;
    ledger.apply({ userId, amount: -stake, type: 'game_stake', refType: 'game_round', refId: id, reason: `${game} #${id}` });
    return { round: { ...q.round.get(id), server_seed: seed.server_seed }, replay: false };
  }

  function closeRound(round, { payout, mult, status, state }) {
    const changed = q.finish.run({ id: round.id, payout, mult, status, state: JSON.stringify(state), now: clock.now() }).changes;
    if (changed !== 1) throw conflict('ROUND_CLOSED', 'Round already finished');
    if (payout > 0) {
      ledger.apply({ userId: round.user_id, amount: payout, type: 'game_win', refType: 'game_round', refId: round.id, reason: `${round.game} #${round.id}` });
    }
    const out = publicRound(q.round.get(round.id));
    tx.afterCommit(() => bus.emit('game:round', out));
    return out;
  }

  // ── Dice ──
  function dice(userId, { stake, target, direction, idempotencyKey }) {
    const g = gameSettings('dice');
    return tx(() => {
      const s = checkStake(stake);
      const count = diceWinCount(target, direction);
      if (count < 200 || count > 9800) throw badRequest('WIN_CHANCE_RANGE', 'Win chance must be 2–98 %');
      const mult = diceMultiplier(count, g.edge);
      checkPotential(Math.floor((stake * mult) / 10000), s, stake);
      const { round, replay } = openRound(userId, 'dice', stake, idempotencyKey, { target, direction, edge: g.edge });
      if (replay) return publicRound(round);
      const roll = diceRoll(floats(round.server_seed, round.client_seed, round.nonce, 1)[0]);
      const win = diceWins(roll, target, direction);
      return closeRound(round, {
        payout: win ? Math.floor((stake * mult) / 10000) : 0,
        mult,
        status: win ? 'won' : 'lost',
        state: { target, direction, edge: g.edge, roll, chance: count / 100 },
      });
    });
  }

  // ── Roulette ──
  function roulette(userId, { bets, idempotencyKey }) {
    gameSettings('roulette');
    const priced = bets.map((b) => ({ ...b, coverage: rouletteCoverage(b) }));
    const stake = priced.reduce((s, b) => s + b.amount, 0);
    return tx(() => {
      const s = checkStake(stake);
      let worst = 0;
      for (let n = 0; n <= 36; n++) worst = Math.max(worst, roulettePayout(priced, n));
      checkPotential(worst, s, stake);
      const stateBets = priced.map(({ kind, numbers, value, amount }) => ({ kind, numbers, value, amount }));
      const { round, replay } = openRound(userId, 'roulette', stake, idempotencyKey, { bets: stateBets });
      if (replay) return publicRound(round);
      const number = rouletteNumber(floats(round.server_seed, round.client_seed, round.nonce, 1)[0]);
      const payout = roulettePayout(priced, number);
      return closeRound(round, {
        payout,
        mult: Math.floor((payout * 10000) / stake),
        status: payout > 0 ? 'won' : 'lost',
        state: { bets: stateBets, number },
      });
    });
  }

  // ── Mines ──
  function minesStart(userId, { stake, mines, idempotencyKey }) {
    const g = gameSettings('mines');
    return tx(() => {
      checkStake(stake);
      const existing = q.activeMines.get(userId);
      if (existing && existing.idempotency_key !== idempotencyKey) throw conflict('MINES_ACTIVE', 'You already have an active Mines round');
      const { round, replay } = openRound(userId, 'mines', stake, idempotencyKey, { mines, edge: g.edge, revealed: [] });
      if (replay) return publicRound(round);
      const positions = minePositions(floats(round.server_seed, round.client_seed, round.nonce, 24), mines);
      const state = { mines, edge: g.edge, revealed: [], positions };
      db.prepare('UPDATE game_rounds SET state_json = ? WHERE id = ?').run(JSON.stringify(state), round.id);
      return publicRound(q.round.get(round.id));
    });
  }

  function activeMinesRound(userId, roundId) {
    const r = q.round.get(roundId);
    if (!r || r.user_id !== userId || r.game !== 'mines') throw notFound('ROUND_NOT_FOUND', 'Round not found');
    if (r.status !== 'active') throw conflict('ROUND_CLOSED', 'Round already finished');
    return r;
  }

  function minesReveal(userId, { roundId, cell }) {
    return tx(() => {
      const r = activeMinesRound(userId, roundId);
      const st = JSON.parse(r.state_json);
      if (st.revealed.includes(cell)) throw badRequest('CELL_REVEALED', 'Cell already revealed');
      if (st.positions.includes(cell)) {
        return closeRound(r, { payout: 0, mult: 0, status: 'lost', state: { ...st, revealed: [...st.revealed, cell], hit: cell } });
      }
      const revealed = [...st.revealed, cell];
      const mult = minesMultiplier(st.mines, revealed.length, st.edge);
      if (revealed.length === 25 - st.mines) return cashoutRound(r, { ...st, revealed }, mult); // all safe cells found
      db.prepare('UPDATE game_rounds SET state_json = ?, multiplier = ? WHERE id = ?').run(JSON.stringify({ ...st, revealed }), mult, r.id);
      return publicRound(q.round.get(r.id));
    });
  }

  function cashoutRound(r, st, mult) {
    const maxPayout = settings.get('max_payout');
    const payout = Math.min(maxPayout, Math.floor((r.stake * mult) / 10000));
    return closeRound(r, { payout, mult, status: 'won', state: st });
  }

  function minesCashout(userId, { roundId }) {
    return tx(() => {
      const r = activeMinesRound(userId, roundId);
      const st = JSON.parse(r.state_json);
      if (st.revealed.length === 0) throw badRequest('NO_PICKS', 'Reveal at least one cell first');
      return cashoutRound(r, st, minesMultiplier(st.mines, st.revealed.length, st.edge));
    });
  }

  function minesActive(userId) {
    const r = q.activeMines.get(userId);
    return r ? publicRound(r) : null;
  }

  // ── read side ──

  /** Public JSON of a round. Mine positions and the server seed are only included once they may be known. */
  function publicRound(r) {
    const st = r.state_json ? JSON.parse(r.state_json) : {};
    const finished = r.status !== 'active';
    let result = st;
    if (r.game === 'mines') {
      const { positions, ...rest } = st;
      result = finished ? st : rest;
      if (!finished) result.nextMultiplier = minesMultiplier(st.mines, (st.revealed?.length ?? 0) + 1, st.edge);
    }
    return {
      id: r.id,
      game: r.game,
      stake: r.stake,
      payout: r.payout,
      multiplier: r.multiplier,
      status: r.status,
      result,
      createdAt: r.created_at,
      finishedAt: r.finished_at,
      fair: r.user_seed_id
        ? { serverSeedHash: r.server_seed_hash, clientSeed: r.client_seed, nonce: r.nonce, serverSeed: r.server_seed ?? null }
        : null,
    };
  }

  function myRounds(userId, game, limit = 20) {
    return db
      .prepare('SELECT * FROM game_rounds WHERE user_id = ? AND game = ? ORDER BY id DESC LIMIT ?')
      .all(userId, game, limit)
      .map(publicRound);
  }

  function recent(game, limit = 20) {
    return db
      .prepare("SELECT * FROM game_rounds WHERE game = ? AND status IN ('won','lost') ORDER BY id DESC LIMIT ?")
      .all(game, limit)
      .map((r) => {
        const p = publicRound(r);
        return { id: p.id, stake: p.stake, payout: p.payout, multiplier: p.multiplier, status: p.status, result: p.result, finishedAt: p.finishedAt };
      });
  }

  function getRound(userId, id) {
    const r = q.round.get(id);
    if (!r || r.user_id !== userId) throw notFound('ROUND_NOT_FOUND', 'Round not found');
    return publicRound(r);
  }

  return { dice, roulette, minesStart, minesReveal, minesCashout, minesActive, myRounds, recent, getRound, publicRound };
}
