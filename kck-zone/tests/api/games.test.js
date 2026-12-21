import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { setup, registerClient, createAdminAgent } from '../helpers.js';
import * as C from '../../public/js/fair/core.js';
import { diceMultiplier, minesMultiplier } from '../../server/services/games/instant.js';
import { crashTimeFor, crashMultiplierAt } from '../../server/services/games/fair.js';
import { checkLedger } from '../../scripts/check-ledger.js';

const key = () => crypto.randomUUID();
const balanceOf = (ctx, id) => ctx.db.prepare('SELECT balance FROM users WHERE id = ?').pluck().get(id);

describe('dice, roulette, mines + seeds', () => {
  let env;
  let p;
  let admin;
  before(async () => {
    env = setup();
    admin = await createAdminAgent(env.ctx, env.app);
    p = await registerClient(env.app, 'gamer');
    await admin.send('post', `/api/admin/users/${p.user.id}/balance`, { direction: 'credit', amount: 100000, reason: 'game funds', confirm: true });
  });
  after(() => env.close());

  test('GET /api/games lists games, edges and limits', async () => {
    const res = await p.get('/api/games');
    assert.equal(res.body.games.dice.edge, 0.01);
    assert.equal(res.body.minStake, 50);
  });

  test('dice: stake debited, win credited, nonce increments, idempotent replay', async () => {
    const seed0 = (await p.get('/api/fair/seed')).body;
    assert.equal(seed0.nonce, 0);
    assert.match(seed0.serverSeedHash, /^[0-9a-f]{64}$/);
    const before = balanceOf(env.ctx, p.user.id);
    const k = key();
    const res = await p.send('post', '/api/games/dice/roll', { stake: 100, target: 5000, direction: 'under', idempotencyKey: k });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const r = res.body.round;
    assert.equal(r.fair.nonce, 0);
    assert.equal(r.fair.serverSeed, null, 'server seed hidden until rotation');
    assert.equal(r.multiplier, diceMultiplier(5000, 0.01));
    const won = r.result.roll < 5000;
    assert.equal(r.status, won ? 'won' : 'lost');
    assert.equal(balanceOf(env.ctx, p.user.id), before - 100 + (won ? 198 : 0));
    const replay = await p.send('post', '/api/games/dice/roll', { stake: 100, target: 5000, direction: 'under', idempotencyKey: k });
    assert.equal(replay.body.round.id, r.id);
    assert.equal(balanceOf(env.ctx, p.user.id), before - 100 + (won ? 198 : 0), 'replay did not charge again');
    assert.equal((await p.get('/api/fair/seed')).body.nonce, 1);
  });

  test('dice validation: chance range, stake limits, max payout, disabled game', async () => {
    const roll = (body) => p.send('post', '/api/games/dice/roll', { idempotencyKey: key(), direction: 'under', ...body });
    assert.equal((await roll({ stake: 100, target: 150 })).body.error.code, 'WIN_CHANCE_RANGE');
    assert.equal((await roll({ stake: 100, target: 9850 })).body.error.code, 'WIN_CHANCE_RANGE');
    assert.equal((await roll({ stake: 10, target: 5000 })).body.error.code, 'STAKE_TOO_LOW');
    assert.equal((await roll({ stake: 50000, target: 200 })).body.error.code, 'MAX_PAYOUT_EXCEEDED');
    const games = (await admin.get('/api/admin/settings')).body.settings.games;
    await admin.send('put', '/api/admin/settings', { games: { ...games, dice: { ...games.dice, enabled: false } } });
    assert.equal((await roll({ stake: 100, target: 5000 })).status, 403);
    await admin.send('put', '/api/admin/settings', { games });
  });

  test('roulette: several chips, payout = Σ amount × 36/n, illegal layout refused', async () => {
    const before = balanceOf(env.ctx, p.user.id);
    const bets = [
      { kind: 'straight', numbers: [17], amount: 10 },
      { kind: 'red', amount: 50 },
      { kind: 'dozen', value: 1, amount: 40 },
    ];
    const res = await p.send('post', '/api/games/roulette/spin', { bets, idempotencyKey: key() });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const n = res.body.round.result.number;
    const red = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);
    const expected = (n === 17 ? 360 : 0) + (red.has(n) ? 100 : 0) + (n >= 1 && n <= 12 ? 120 : 0);
    assert.equal(res.body.round.payout, expected);
    assert.equal(balanceOf(env.ctx, p.user.id), before - 100 + expected);
    const bad = await p.send('post', '/api/games/roulette/spin', { bets: [{ kind: 'split', numbers: [3, 4], amount: 60 }], idempotencyKey: key() });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error.code, 'ILLEGAL_BET');
    const small = await p.send('post', '/api/games/roulette/spin', { bets: [{ kind: 'red', amount: 49 }], idempotencyKey: key() });
    assert.equal(small.body.error.code, 'STAKE_TOO_LOW', 'min stake applies to the total');
  });

  test('mines: positions never leave the server while active; reveal / cashout; one active round; seed locked', async () => {
    const start = await p.send('post', '/api/games/mines/start', { stake: 100, mines: 3, idempotencyKey: key() });
    assert.equal(start.status, 200, JSON.stringify(start.body));
    const round = start.body.round;
    assert.equal(round.result.positions, undefined, 'positions hidden');
    assert.equal(JSON.stringify(start.body).includes('positions'), false);
    assert.equal((await p.get('/api/games/mines/active')).body.round.id, round.id);
    assert.equal((await p.send('post', '/api/games/mines/start', { stake: 100, mines: 3, idempotencyKey: key() })).body.error.code, 'MINES_ACTIVE');
    assert.equal((await p.send('post', '/api/fair/rotate')).body.error.code, 'MINES_ACTIVE');
    assert.equal((await p.send('post', '/api/games/mines/cashout', { roundId: round.id })).body.error.code, 'NO_PICKS');

    // Use the server's own positions (test-only peek) to play a safe cell, then cash out.
    const positions = JSON.parse(env.ctx.db.prepare('SELECT state_json FROM game_rounds WHERE id = ?').pluck().get(round.id)).positions;
    const safe = [...Array(25).keys()].filter((c) => !positions.includes(c));
    const r1 = await p.send('post', '/api/games/mines/reveal', { roundId: round.id, cell: safe[0] });
    assert.equal(r1.body.round.status, 'active');
    assert.equal(r1.body.round.multiplier, minesMultiplier(3, 1, 0.01));
    assert.equal(r1.body.round.result.positions, undefined);
    assert.equal((await p.send('post', '/api/games/mines/reveal', { roundId: round.id, cell: safe[0] })).body.error.code, 'CELL_REVEALED');
    const before = balanceOf(env.ctx, p.user.id);
    const out = await p.send('post', '/api/games/mines/cashout', { roundId: round.id });
    assert.equal(out.body.round.status, 'won');
    assert.equal(out.body.round.payout, Math.floor((100 * minesMultiplier(3, 1, 0.01)) / 10000));
    assert.deepEqual(out.body.round.result.positions, positions, 'positions revealed after the round');
    assert.equal(balanceOf(env.ctx, p.user.id), before + out.body.round.payout);
    assert.equal((await p.send('post', '/api/games/mines/cashout', { roundId: round.id })).body.error.code, 'ROUND_CLOSED');

    // A losing round: click a mine.
    const s2 = (await p.send('post', '/api/games/mines/start', { stake: 50, mines: 24, idempotencyKey: key() })).body.round;
    const pos2 = JSON.parse(env.ctx.db.prepare('SELECT state_json FROM game_rounds WHERE id = ?').pluck().get(s2.id)).positions;
    const boom = await p.send('post', '/api/games/mines/reveal', { roundId: s2.id, cell: pos2[0] });
    assert.equal(boom.body.round.status, 'lost');
    assert.equal(boom.body.round.payout, 0);
    // Other users cannot touch my round.
    const other = await registerClient(env.app, 'other_g');
    assert.equal((await other.send('post', '/api/games/mines/reveal', { roundId: s2.id, cell: 1 })).status, 404);
  });

  test('rotate: previous server seed revealed; every round of that seed re-computes in the browser verifier', async () => {
    const res = await p.send('put', '/api/fair/client-seed', { clientSeed: 'nino-seed_2' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const prev = res.body.previous;
    assert.equal(await C.sha256Hex(prev.serverSeed), prev.serverSeedHash);
    assert.equal(res.body.next.clientSeed, 'nino-seed_2');
    assert.equal(res.body.next.nonce, 0);
    const rounds = [
      ...(await p.get('/api/games/dice/mine')).body.items,
      ...(await p.get('/api/games/roulette/mine')).body.items,
      ...(await p.get('/api/games/mines/mine')).body.items,
    ];
    assert.ok(rounds.length >= 4);
    for (const r of rounds) {
      assert.equal(r.fair.serverSeed, prev.serverSeed, 'server seed now visible on the round');
      const fl = await C.floats(r.fair.serverSeed, r.fair.clientSeed, r.fair.nonce, 24);
      if (r.game === 'dice') assert.equal(C.diceRoll(fl[0]), r.result.roll);
      if (r.game === 'roulette') assert.equal(C.rouletteNumber(fl[0]), r.result.number);
      if (r.game === 'mines') assert.deepEqual(C.minePositions(fl, r.result.mines), r.result.positions);
    }
    assert.equal((await p.send('put', '/api/fair/client-seed', { clientSeed: 'bad seed!' })).status, 400);
    assert.deepEqual(checkLedger(env.ctx.db).problems, []);
  });
});

describe('KÇK Rocket (crash)', () => {
  let env;
  let a;
  let b;
  before(async () => {
    env = setup({ clockStart: Date.UTC(2026, 5, 1, 12) });
    env.ctx.crash.ensureChain();
    env.ctx.crash.recover();
    a = await registerClient(env.app, 'pilot_a');
    b = await registerClient(env.app, 'pilot_b');
  });
  after(() => env.close());

  const crash = () => env.ctx.crash;
  /** Advance to a round whose crash point is at least `min` (hundredths). */
  function roundWithCrashAtLeast(min) {
    for (let i = 0; i < 200; i++) {
      crash().step();
      const cur = crash().current();
      if (cur.phase === 'betting' && cur.crash >= min) return cur;
      env.clock.advance(60_000);
      crash().step(); // start
      env.clock.advance(10 * 60_000);
      crash().step(); // crash
      env.clock.advance(5_000);
    }
    throw new Error('no suitable round');
  }

  test('betting phase: 2 slots per user, third refused, betting closes after 6 s', async () => {
    const cur = roundWithCrashAtLeast(150);
    const bet = (agent, body) => agent.send('post', '/api/games/crash/bet', { idempotencyKey: key(), ...body });
    assert.equal((await bet(a, { slot: 1, amount: 100 })).status, 200);
    assert.equal((await bet(a, { slot: 2, amount: 100, autoCashout: 120 })).status, 200);
    assert.equal((await bet(a, { slot: 2, amount: 100 })).body.error.code, 'SLOT_TAKEN');
    assert.equal((await bet(b, { slot: 1, amount: 200, autoCashout: cur.crash + 1 })).status, 200);
    assert.equal(balanceOf(env.ctx, a.user.id), 300);
    const state = (await a.get('/api/games/crash/state')).body;
    assert.equal(state.round.phase, 'betting');
    assert.equal(state.round.crashPoint, null, 'crash point secret while betting');
    assert.equal(state.players.length, 3);
    env.clock.set(cur.bettingEndsAt);
    crash().step();
    assert.equal(crash().current().phase, 'running');
    assert.equal((await bet(b, { slot: 2, amount: 100 })).body.error.code, 'BETTING_CLOSED');
  });

  test('cash-out is judged by the server clock; auto cash-out pays exactly its target; others lose at the crash', async () => {
    const cur = crash().current();
    // Auto 1.20x happens before a manual cash-out at 1.30x (the round crashes at ≥ 1.50x).
    env.clock.set(cur.startedAt + crashTimeFor(120) + 1);
    crash().step();
    const autoBet = env.ctx.db.prepare("SELECT * FROM game_rounds WHERE crash_round_id = ? AND user_id = ? AND slot = 2").get(cur.id, a.user.id);
    assert.equal(autoBet.status, 'won');
    assert.equal(autoBet.payout, 120, 'exactly 1.20x');

    const t = cur.startedAt + crashTimeFor(130) + 3;
    env.clock.set(t);
    const res = await a.send('post', '/api/games/crash/cashout', { slot: 1 });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const m = crashMultiplierAt(t - cur.startedAt);
    assert.equal(res.body.cashout.multiplier, m);
    assert.equal(res.body.cashout.payout, Math.floor((100 * m) / 100));
    assert.equal((await a.send('post', '/api/games/crash/cashout', { slot: 1 })).body.error.code, 'ROUND_CLOSED');

    env.clock.set(cur.crashAt + 1);
    assert.equal((await b.send('post', '/api/games/crash/cashout', { slot: 1 })).body.error.code, 'CRASHED', 'too late by the server clock');
    crash().step();
    const bBet = env.ctx.db.prepare("SELECT * FROM game_rounds WHERE crash_round_id = ? AND user_id = ?").get(cur.id, b.user.id);
    assert.equal(bBet.status, 'lost', 'auto target above the crash point loses');
    assert.equal(crash().current().phase, 'crashed');
    assert.equal(balanceOf(env.ctx, a.user.id), 300 + 120 + res.body.cashout.payout);
  });

  test('provably fair: revealed hash chains to the previous one and re-computes the crash point', async () => {
    const info = (await a.get('/api/fair/crash')).body;
    assert.ok(info.rounds.length >= 1);
    for (const r of info.rounds) {
      const fr = (await a.get(`/api/fair/crash/${r.id}`)).body.round;
      assert.equal(await C.sha256Hex(fr.hash), fr.previousHash, 'sha256(hash_i) = hash_{i−1}');
      assert.equal(fr.edgeBp, 300);
      assert.equal(await C.crashPoint(fr.hash, info.salt, fr.edgeBp), fr.crashPoint);
    }
    // The chain ends at the published commitment.
    const first = (await a.get(`/api/fair/crash/${info.rounds[info.rounds.length - 1].id}`)).body.round;
    if (first.chainIdx === 1) assert.equal(first.previousHash, info.commitment);
  });

  test('restart during a round: round aborted, open bets refunded with game_refund', async () => {
    env.clock.advance(5000);
    crash().step(); // new betting round
    const cur = crash().current();
    assert.equal(cur.phase, 'betting');
    await b.send('post', '/api/games/crash/bet', { slot: 1, amount: 50, idempotencyKey: key() });
    const before = balanceOf(env.ctx, b.user.id);
    crash().recover(); // what start() does after a restart
    assert.equal(env.ctx.db.prepare('SELECT status FROM crash_rounds WHERE id = ?').pluck().get(cur.id), 'aborted');
    assert.equal(balanceOf(env.ctx, b.user.id), before + 50);
    assert.equal(env.ctx.db.prepare("SELECT COUNT(*) FROM ledger WHERE type = 'game_refund' AND user_id = ?").pluck().get(b.user.id), 1);
    assert.deepEqual(checkLedger(env.ctx.db).problems, []);
  });
});
