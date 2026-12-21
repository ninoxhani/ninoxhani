// KÇK Rocket — shared crash rounds.
//
// Provably fair seed chain: s_N random; s_{i−1} = sha256(s_i). s_0 is the public commitment; rounds use
// s_1, s_2, … in order, so every revealed hash satisfies sha256(s_i) = s_{i−1}, while future hashes cannot be
// derived from past ones. Crash point from HMAC(s_i, salt) with salt = s_0 (see fair.js / core.js).
//
// Timing is judged by the SERVER clock only:
//   crash time  t_c = ln(crash) / 0.00006 ms after start
//   cash-out received at server time t < t_c pays floor(stake × m(t)); auto cash-out T ≤ crash pays T exactly.
import crypto from 'node:crypto';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../../lib/errors.js';
import { sha256Hex, crashPoint, crashMultiplierAt, crashTimeFor } from './fair.js';

const BETTING_MS = 6000;
const PAUSE_MS = 3000;
const TICK_BROADCAST_MS = 250;
const HISTORY = 20;

export function createCrashGame({ db, tx, clock, settings, ledger, bus, log = console, chainLength = 100_000 }) {
  const q = {
    chainCount: db.prepare('SELECT COUNT(*) FROM crash_chain'),
    commitment: db.prepare('SELECT hash FROM crash_chain WHERE idx = 0'),
    nextChain: db.prepare('SELECT * FROM crash_chain WHERE used = 0 AND idx > 0 ORDER BY idx LIMIT 1'),
    useChain: db.prepare('UPDATE crash_chain SET used = 1 WHERE idx = ?'),
    insertChain: db.prepare('INSERT INTO crash_chain (idx, hash) VALUES (?, ?)'),
    insertRound: db.prepare(
      `INSERT INTO crash_rounds (chain_idx, crash_point, status, betting_ends_at, created_at, edge_bp)
       VALUES (?, ?, 'betting', ?, ?, ?) RETURNING *`,
    ),
    round: db.prepare('SELECT * FROM crash_rounds WHERE id = ?'),
    setRunning: db.prepare("UPDATE crash_rounds SET status = 'running', started_at = ? WHERE id = ? AND status = 'betting'"),
    setCrashed: db.prepare("UPDATE crash_rounds SET status = 'crashed', crashed_at = ? WHERE id = ? AND status = 'running'"),
    unfinished: db.prepare("SELECT * FROM crash_rounds WHERE status IN ('betting','running')"),
    abort: db.prepare("UPDATE crash_rounds SET status = 'aborted', crashed_at = ? WHERE id = ?"),
    activeBets: db.prepare("SELECT * FROM game_rounds WHERE crash_round_id = ? AND status = 'active'"),
    allBets: db.prepare(
      `SELECT gr.id, gr.user_id, gr.slot, gr.stake, gr.payout, gr.multiplier, gr.auto_cashout, gr.status, u.username
         FROM game_rounds gr JOIN users u ON u.id = gr.user_id WHERE gr.crash_round_id = ? ORDER BY gr.id`,
    ),
    insertBet: db.prepare(
      `INSERT INTO game_rounds (user_id, game, stake, payout, crash_round_id, slot, auto_cashout, status, idempotency_key, created_at)
       VALUES (@userId, 'crash', @stake, 0, @roundId, @slot, @auto, 'active', @key, @now) RETURNING id`,
    ),
    betByKey: db.prepare('SELECT * FROM game_rounds WHERE user_id = ? AND idempotency_key = ?'),
    betBySlot: db.prepare("SELECT * FROM game_rounds WHERE crash_round_id = ? AND user_id = ? AND slot = ?"),
    finishBet: db.prepare(
      `UPDATE game_rounds SET payout = @payout, multiplier = @mult, status = @status, finished_at = @now
        WHERE id = @id AND status = 'active'`,
    ),
    history: db.prepare(
      `SELECT cr.id, cr.crash_point AS crashPoint, cc.hash, cr.chain_idx AS chainIdx, cr.crashed_at AS crashedAt, cr.edge_bp AS edgeBp
         FROM crash_rounds cr JOIN crash_chain cc ON cc.idx = cr.chain_idx
        WHERE cr.status = 'crashed' ORDER BY cr.id DESC LIMIT ?`,
    ),
    user: db.prepare('SELECT username, status FROM users WHERE id = ?'),
  };

  /** In-memory state of the current round (authoritative copy is in the DB). */
  let cur = null; // { id, chainIdx, crash, phase, bettingEndsAt, startedAt, crashAt, nextAt }
  let timer = null;
  let lastBroadcast = 0;

  // ───────────── chain ─────────────
  function ensureChain() {
    if (q.chainCount.pluck().get() > 0) return;
    const t0 = Date.now();
    const hashes = new Array(chainLength + 1);
    hashes[chainLength] = crypto.randomBytes(32).toString('hex');
    for (let i = chainLength; i > 0; i--) hashes[i - 1] = sha256Hex(hashes[i]);
    db.transaction(() => {
      for (let i = 0; i <= chainLength; i++) q.insertChain.run(i, hashes[i]);
    }).immediate();
    log.info?.(`[crash] seed chain of ${chainLength} rounds created in ${Date.now() - t0} ms`);
  }

  const commitment = () => q.commitment.pluck().get();

  // ───────────── lifecycle ─────────────

  /** After a restart: unfinished rounds are aborted and their open bets refunded (approved rule). */
  function recover() {
    tx(() => {
      for (const r of q.unfinished.all()) {
        for (const b of q.activeBets.all(r.id)) {
          q.finishBet.run({ id: b.id, payout: 0, mult: 0, status: 'refunded', now: clock.now() });
          ledger.apply({ userId: b.user_id, amount: b.stake, type: 'game_refund', refType: 'game_round', refId: b.id, reason: `KÇK Rocket round ${r.id} aborted` });
        }
        q.abort.run(clock.now(), r.id);
      }
    });
    cur = null; // never resume an aborted round from memory
  }

  function newRound() {
    const g = settings.get('games').crash;
    if (!g.enabled) {
      cur = null;
      return;
    }
    tx(() => {
      const chain = q.nextChain.get();
      if (!chain) throw new Error('crash seed chain exhausted');
      q.useChain.run(chain.idx);
      const edgeBp = Math.round(g.edge * 10000);
      const crash = crashPoint(chain.hash, commitment(), edgeBp);
      const now = clock.now();
      const row = q.insertRound.get(chain.idx, crash, now + BETTING_MS, now, edgeBp);
      cur = { id: row.id, chainIdx: chain.idx, crash, phase: 'betting', bettingEndsAt: now + BETTING_MS, startedAt: null, crashAt: null, nextAt: null };
      tx.afterCommit(() => bus.emit('crash:betting', { roundId: row.id, chainIdx: chain.idx, bettingEndsAt: cur.bettingEndsAt, commitment: commitment() }));
    });
  }

  function startRunning(now) {
    tx(() => {
      q.setRunning.run(now, cur.id);
      cur.phase = 'running';
      cur.startedAt = now;
      cur.crashAt = now + crashTimeFor(cur.crash);
      tx.afterCommit(() => bus.emit('crash:start', { roundId: cur.id, startedAt: now }));
    });
  }

  function payout(stake, mult) {
    return Math.min(settings.get('max_payout'), Math.floor((stake * mult) / 100));
  }

  function settleCashout(bet, mult, now) {
    const amount = payout(bet.stake, mult);
    const changed = q.finishBet.run({ id: bet.id, payout: amount, mult: mult * 100, status: 'won', now }).changes;
    if (!changed) return null;
    ledger.apply({ userId: bet.user_id, amount, type: 'game_win', refType: 'game_round', refId: bet.id, reason: `KÇK Rocket ${(mult / 100).toFixed(2)}x` });
    const username = q.user.get(bet.user_id).username;
    const ev = { roundId: cur.id, userId: bet.user_id, username, slot: bet.slot, multiplier: mult, payout: amount };
    tx.afterCommit(() => bus.emit('crash:cashout', ev));
    return ev;
  }

  /** Auto cash-outs whose target time has passed (each pays exactly its target). */
  function runAutoCashouts(now) {
    tx(() => {
      for (const b of q.activeBets.all(cur.id)) {
        if (b.auto_cashout == null || b.auto_cashout > cur.crash) continue;
        if (cur.startedAt + crashTimeFor(b.auto_cashout) <= now) settleCashout(b, b.auto_cashout, now);
      }
    });
  }

  function crashNow(now) {
    tx(() => {
      // Autos with target ≤ crash point that were not processed yet still win (their time came before the crash).
      for (const b of q.activeBets.all(cur.id)) {
        if (b.auto_cashout != null && b.auto_cashout <= cur.crash) settleCashout(b, b.auto_cashout, now);
        else q.finishBet.run({ id: b.id, payout: 0, mult: 0, status: 'lost', now });
      }
      q.setCrashed.run(now, cur.id);
      const hash = db.prepare('SELECT hash FROM crash_chain WHERE idx = ?').pluck().get(cur.chainIdx);
      const ev = { roundId: cur.id, crashPoint: cur.crash, hash, chainIdx: cur.chainIdx };
      tx.afterCommit(() => bus.emit('crash:end', ev));
      cur.phase = 'crashed';
      cur.nextAt = now + PAUSE_MS;
    });
  }

  /** Advance the state machine to `clock.now()`. Called by the timer (every 50 ms) and by tests. */
  function step() {
    const now = clock.now();
    if (!cur) {
      newRound();
      return;
    }
    if (cur.phase === 'betting' && now >= cur.bettingEndsAt) startRunning(now);
    if (cur.phase === 'running') {
      if (now >= cur.crashAt) crashNow(now);
      else {
        runAutoCashouts(now);
        if (now - lastBroadcast >= TICK_BROADCAST_MS) {
          lastBroadcast = now;
          bus.emit('crash:tick', { roundId: cur.id, m: crashMultiplierAt(now - cur.startedAt), t: now - cur.startedAt });
        }
      }
    }
    if (cur.phase === 'crashed' && now >= cur.nextAt) newRound();
  }

  // ───────────── player actions ─────────────

  function placeBet(userId, { slot, amount, autoCashout, idempotencyKey }) {
    return tx(() => {
      const prior = q.betByKey.get(userId, idempotencyKey);
      if (prior) return publicBet(prior);
      const g = settings.get('games').crash;
      if (!g.enabled) throw forbidden('GAME_DISABLED', 'This game is disabled');
      if (!cur || cur.phase !== 'betting' || clock.now() >= cur.bettingEndsAt) throw conflict('BETTING_CLOSED', 'Betting is closed for this round');
      const s = settings.getAll();
      if (amount < s.min_stake) throw unprocessable('STAKE_TOO_LOW', 'Stake below minimum', { min: s.min_stake });
      if (amount > s.max_stake) throw unprocessable('STAKE_TOO_HIGH', 'Stake above maximum', { max: s.max_stake });
      if (autoCashout != null && autoCashout < 101) throw badRequest('AUTO_CASHOUT_RANGE', 'Auto cash-out must be at least 1.01x');
      if (q.user.get(userId)?.status !== 'active') throw forbidden('ACCOUNT_BLOCKED', 'Account blocked');
      if (q.betBySlot.get(cur.id, userId, slot)) throw conflict('SLOT_TAKEN', 'You already have a bet in this slot');
      const id = q.insertBet.get({ userId, stake: amount, roundId: cur.id, slot, auto: autoCashout ?? null, key: idempotencyKey, now: clock.now() }).id;
      ledger.apply({ userId, amount: -amount, type: 'game_stake', refType: 'game_round', refId: id, reason: `KÇK Rocket round ${cur.id}` });
      const username = q.user.get(userId).username;
      tx.afterCommit(() => bus.emit('crash:bet', { roundId: cur.id, username, slot, amount, autoCashout: autoCashout ?? null }));
      return publicBet(db.prepare('SELECT * FROM game_rounds WHERE id = ?').get(id));
    });
  }

  /** Manual cash-out, judged at the server's time of receipt. */
  function cashout(userId, { slot }) {
    const now = clock.now(); // read first: this is the moment that counts
    return tx(() => {
      if (!cur || cur.phase !== 'running') throw conflict('NOT_RUNNING', 'The rocket is not flying');
      const bet = q.betBySlot.get(cur.id, userId, slot);
      if (!bet) throw notFound('BET_NOT_FOUND', 'No bet in this slot');
      if (bet.status !== 'active') throw conflict('ROUND_CLOSED', 'Bet already settled');
      if (now >= cur.crashAt) throw conflict('CRASHED', 'Too late — the rocket crashed');
      const mult = Math.min(cur.crash, crashMultiplierAt(now - cur.startedAt));
      return settleCashout(bet, mult, now);
    });
  }

  const publicBet = (b) => ({
    id: b.id,
    roundId: b.crash_round_id,
    slot: b.slot,
    stake: b.stake,
    autoCashout: b.auto_cashout,
    status: b.status,
    payout: b.payout,
    multiplier: b.multiplier,
  });

  function state(userId = null) {
    const bets = cur ? q.allBets.all(cur.id) : [];
    return {
      serverTime: clock.now(),
      round: cur
        ? {
            id: cur.id,
            chainIdx: cur.chainIdx,
            phase: cur.phase,
            bettingEndsAt: cur.bettingEndsAt,
            startedAt: cur.startedAt,
            // The crash point is only public once the round has crashed.
            crashPoint: cur.phase === 'crashed' ? cur.crash : null,
            nextAt: cur.nextAt,
          }
        : null,
      players: bets.map((b) => ({
        username: b.username,
        slot: b.slot,
        amount: b.stake,
        status: b.status,
        multiplier: b.status === 'won' ? b.multiplier / 100 : null,
        payout: b.payout,
        mine: userId === b.user_id,
      })),
      myBets: userId ? bets.filter((b) => b.user_id === userId).map((b) => ({ slot: b.slot, stake: b.stake, autoCashout: b.auto_cashout, status: b.status, payout: b.payout, multiplier: b.multiplier })) : [],
      history: q.history.all(HISTORY).map((h) => ({ id: h.id, crashPoint: h.crashPoint })),
      commitment: commitment(),
    };
  }

  function fairInfo() {
    return { commitment: commitment(), salt: commitment(), rounds: q.history.all(50) };
  }

  function fairRound(id) {
    const r = q.round.get(id);
    if (!r) throw notFound('ROUND_NOT_FOUND', 'Round not found');
    const hash = r.status === 'crashed' ? db.prepare('SELECT hash FROM crash_chain WHERE idx = ?').pluck().get(r.chain_idx) : null;
    const prev = db.prepare('SELECT hash FROM crash_chain WHERE idx = ?').pluck().get(r.chain_idx - 1);
    return {
      id: r.id,
      chainIdx: r.chain_idx,
      status: r.status,
      crashPoint: r.status === 'crashed' ? r.crash_point : null,
      edgeBp: r.edge_bp,
      hash,
      previousHash: prev,
      salt: commitment(),
    };
  }

  return {
    ensureChain,
    recover,
    step,
    placeBet,
    cashout,
    state,
    fairInfo,
    fairRound,
    current: () => cur,
    start(intervalMs = 50) {
      ensureChain();
      recover();
      step();
      timer = setInterval(() => {
        try {
          step();
        } catch (err) {
          log.error('[crash] step failed:', err);
        }
      }, intervalMs);
      timer.unref?.();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
