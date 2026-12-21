import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { setup, registerClient, createAdminAgent } from '../helpers.js';
import { multipleOdds, singlePayout, payoutFor } from '../../server/lib/money.js';
import { betOutcome } from '../../server/services/settlement.js';
import { resolve } from '../../server/services/odds/markets.js';
import { checkLedger } from '../../scripts/check-ledger.js';

const key = () => crypto.randomUUID();
const balanceOf = (ctx, id) => ctx.db.prepare('SELECT balance FROM users WHERE id = ?').pluck().get(id);

/** First upcoming match with all its markets (from the public API shape). */
const matchList = (ctx) => ctx.sports.listMatches({ status: 'upcoming' });
const fullMatch = (ctx, id) => ctx.sports.getMatch(id);
const sel = (match, type, k, line = null) => {
  const mk = match.markets.find((m) => m.type === type && m.line === line);
  return mk.selections.find((s) => s.key === k);
};
const bet = (agent, body) => agent.send('post', '/api/bets', { acceptOddsChanges: false, idempotencyKey: key(), ...body });
const single = (agent, s, stake = 50) => bet(agent, { type: 'single', stake, selections: [{ selectionId: s.id, odds: s.odds }] });

describe('money math', () => {
  test('multiple odds: multiply, then round down to 2 decimals (BigInt)', () => {
    assert.equal(multipleOdds([185, 210]), 388n); // 3.885 -> 3.88
    assert.equal(multipleOdds([150, 150, 150]), 337n); // 3.375 -> 3.37
    assert.equal(multipleOdds([101, 101]), 102n); // 1.0201 -> 1.02
    assert.equal(multipleOdds(Array(10).fill(50000)), 500n ** 10n * 100n);
    assert.equal(singlePayout(50, 185), 92); // 92.5 -> 92
    assert.equal(payoutFor(50, 388n), 194n);
  });

  test('bet outcome from legs (void legs count 1.00)', () => {
    const b = { type: 'multiple', stake: 100 };
    assert.deepEqual(betOutcome(b, [{ odds: 200, result: 'won' }, { odds: 300, result: 'lost' }]).status, 'lost');
    assert.deepEqual(betOutcome(b, [{ odds: 200, result: 'won' }, { odds: 300, result: 'pending' }]).status, 'open');
    assert.deepEqual(betOutcome(b, [{ odds: 200, result: 'lost' }, { odds: 300, result: 'pending' }]).status, 'lost', 'a lost leg settles a multiple at once');
    const w = betOutcome(b, [{ odds: 185, result: 'won' }, { odds: 210, result: 'won' }]);
    assert.deepEqual([w.status, w.payout], ['won', 388]);
    const v = betOutcome(b, [{ odds: 185, result: 'won' }, { odds: 210, result: 'void' }]);
    assert.deepEqual([v.status, v.payout], ['won', 185]);
    const allVoid = betOutcome(b, [{ odds: 185, result: 'void' }, { odds: 210, result: 'void' }]);
    assert.deepEqual([allVoid.status, allVoid.payout], ['void', 100]);
  });
});

describe('bet placement', () => {
  let env;
  let alice;
  let admin;
  let match;
  let match2;
  before(async () => {
    env = setup({ clockStart: Date.UTC(2026, 5, 1, 12) });
    env.ctx.scheduler.ensureFixtures();
    admin = await createAdminAgent(env.ctx, env.app);
    alice = await registerClient(env.app, 'alice');
    const list = matchList(env.ctx);
    match = fullMatch(env.ctx, list[0].id);
    match2 = fullMatch(env.ctx, list[1].id);
  });
  after(() => env.close());

  test('single: 201, stake debited via ledger bet_stake, bet open with its leg', async () => {
    const s = sel(match, '1X2', '1');
    const res = await single(alice, s, 50);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const b = res.body.bet;
    assert.equal(b.status, 'open');
    assert.equal(b.totalOdds, s.odds);
    assert.equal(b.potentialWin, Math.floor((50 * s.odds) / 100));
    assert.equal(b.legs[0].match.id, match.id);
    assert.equal(balanceOf(env.ctx, alice.user.id), 450);
    const row = env.ctx.db.prepare("SELECT * FROM ledger WHERE type = 'bet_stake' AND reference_id = ?").get(b.id);
    assert.equal(row.amount, -50);
  });

  test('validation: stake limits, balance, wrong type sizes, same match, duplicates, unknown selection', async () => {
    const s1 = sel(match, '1X2', '1');
    const s2 = sel(match, 'BTTS', 'yes');
    const t = sel(match2, '1X2', 'X');
    const cases = [
      [{ type: 'single', stake: 49, selections: [{ selectionId: s1.id, odds: s1.odds }] }, 422, 'STAKE_TOO_LOW'],
      [{ type: 'single', stake: 50001, selections: [{ selectionId: s1.id, odds: s1.odds }] }, 422, 'STAKE_TOO_HIGH'],
      [{ type: 'single', stake: 451, selections: [{ selectionId: s1.id, odds: s1.odds }] }, 422, 'INSUFFICIENT_BALANCE'],
      [{ type: 'single', stake: 50, selections: [{ selectionId: s1.id, odds: s1.odds }, { selectionId: t.id, odds: t.odds }] }, 400, 'SINGLE_NEEDS_ONE'],
      [{ type: 'multiple', stake: 50, selections: [{ selectionId: s1.id, odds: s1.odds }] }, 400, 'MULTIPLE_SIZE'],
      [{ type: 'multiple', stake: 50, selections: [{ selectionId: s1.id, odds: s1.odds }, { selectionId: s2.id, odds: s2.odds }] }, 422, 'SAME_MATCH'],
      [{ type: 'multiple', stake: 50, selections: [{ selectionId: t.id, odds: t.odds }, { selectionId: t.id, odds: t.odds }] }, 400, 'DUPLICATE_SELECTION'],
      [{ type: 'single', stake: 50, selections: [{ selectionId: 99999999, odds: 200 }] }, 422, 'SELECTION_NOT_FOUND'],
      [{ type: 'single', stake: 50.5, selections: [{ selectionId: s1.id, odds: s1.odds }] }, 400, 'VALIDATION_ERROR'],
      [{ type: 'single', stake: 50, selections: [{ selectionId: s1.id, odds: 100 }] }, 400, 'VALIDATION_ERROR'],
    ];
    for (const [body, status, code] of cases) {
      const res = await bet(alice, body);
      assert.equal(res.status, status, `${code}: ${JSON.stringify(res.body)}`);
      assert.equal(res.body.error.code, code);
    }
    assert.equal(balanceOf(env.ctx, alice.user.id), 450, 'no rejected bet touched the balance');
    const anon = await registerClient(env.app, 'nobody_bets');
    await anon.send('post', '/api/auth/logout');
    assert.equal((await single(anon, s1)).status, 401);
  });

  test('odds changed: 409 with the new odds and nothing written; accept → placed at current odds', async () => {
    const s = sel(match, 'OU', 'over', 25);
    const before = env.ctx.db.prepare('SELECT COUNT(*) FROM bets').pluck().get();
    const res = await bet(alice, { type: 'single', stake: 50, selections: [{ selectionId: s.id, odds: s.odds + 7 }] });
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'ODDS_CHANGED');
    assert.deepEqual(res.body.error.details.changes, [{ selectionId: s.id, odds: s.odds, available: true }]);
    assert.equal(env.ctx.db.prepare('SELECT COUNT(*) FROM bets').pluck().get(), before);

    const ok = await bet(alice, { type: 'single', stake: 50, acceptOddsChanges: true, selections: [{ selectionId: s.id, odds: s.odds + 7 }] });
    assert.equal(ok.status, 201);
    assert.equal(ok.body.oddsChanged, true);
    assert.equal(ok.body.bet.totalOdds, s.odds, 'placed at the server price, never the client price');
  });

  test('idempotency: replay returns the same bet once; different body with same key → 409; parallel replays → one bet', async () => {
    const s = sel(match2, '1X2', '2');
    const k = key();
    const body = { type: 'single', stake: 50, idempotencyKey: k, selections: [{ selectionId: s.id, odds: s.odds }] };
    const balance = balanceOf(env.ctx, alice.user.id);
    const results = await Promise.all([1, 2, 3, 4, 5].map(() => bet(alice, body)));
    const ids = new Set(results.map((r) => r.body.bet?.id));
    assert.equal(ids.size, 1, 'one bet for five identical requests');
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 200, 200, 200, 201]);
    assert.equal(balanceOf(env.ctx, alice.user.id), balance - 50, 'charged once');
    const other = await bet(alice, { ...body, stake: 60 });
    assert.equal(other.status, 409);
    assert.equal(other.body.error.code, 'IDEMPOTENCY_CONFLICT');
  });

  test('20 parallel bets of 50 on a 500 balance: exactly 10 succeed, never overdrawn', async () => {
    const bob = await registerClient(env.app, 'bob_parallel');
    const s = sel(match2, 'BTTS', 'no');
    const results = await Promise.all(Array.from({ length: 20 }, () => single(bob, s, 50)));
    assert.equal(results.filter((r) => r.status === 201).length, 10);
    assert.ok(results.filter((r) => r.status !== 201).every((r) => r.body.error.code === 'INSUFFICIENT_BALANCE'));
    assert.equal(balanceOf(env.ctx, bob.user.id), 0);
    assert.deepEqual(checkLedger(env.ctx.db).problems, []);
  });

  test('multiple: total odds = product rounded down; max payout enforced with a max-stake hint', async () => {
    const a = sel(match, '1X2', 'X');
    const b2 = sel(match2, 'OU', 'under', 25);
    const res = await bet(alice, { type: 'multiple', stake: 50, selections: [{ selectionId: a.id, odds: a.odds }, { selectionId: b2.id, odds: b2.odds }] });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(BigInt(res.body.bet.totalOdds), multipleOdds([a.odds, b2.odds]));
    assert.equal(res.body.bet.potentialWin, Number(payoutFor(50, multipleOdds([a.odds, b2.odds]))));

    const rich = await registerClient(env.app, 'richie');
    await admin.send('post', `/api/admin/users/${rich.user.id}/balance`, { direction: 'credit', amount: 100000, reason: 'test funds', confirm: true });
    const cs = match.markets.find((m) => m.type === 'CS').selections.reduce((x, y) => (y.odds > x.odds ? y : x));
    const big = await single(rich, cs, 50000);
    if (Math.floor((50000 * cs.odds) / 100) > 1_000_000) {
      assert.equal(big.status, 422);
      assert.equal(big.body.error.code, 'MAX_PAYOUT_EXCEEDED');
      assert.equal(big.body.error.details.maxStake, Math.floor((1_000_000 * 100) / cs.odds));
    }
  });

  test('suspended market / unavailable selection / admin override', async () => {
    const s = sel(match2, 'DC', '1X');
    const mk = match2.markets.find((m) => m.type === 'DC');
    assert.equal((await admin.send('post', `/api/admin/markets/${mk.id}/suspend`)).status, 200);
    const closed = await single(alice, s);
    assert.equal(closed.status, 422);
    assert.equal(closed.body.error.code, 'MARKET_CLOSED');
    assert.equal((await admin.send('post', `/api/admin/markets/${mk.id}/reopen`)).status, 200);
    assert.equal((await single(alice, s)).status, 201);

    // Manual odds: the bet must be placed at the override.
    const t = sel(match2, '1X2', '1');
    const ov = await admin.send('put', `/api/admin/selections/${t.id}/odds`, { odds: t.odds - 5 });
    assert.equal(ov.status, 200);
    const stale = await single(alice, t);
    assert.equal(stale.status, 409);
    assert.equal(stale.body.error.details.changes[0].odds, t.odds - 5);
    const okBet = await single(alice, { id: t.id, odds: t.odds - 5 });
    assert.equal(okBet.status, 201);
    assert.equal(okBet.body.bet.totalOdds, t.odds - 5);
    // An override that would hand the player an edge makes the selection unavailable.
    await admin.send('put', `/api/admin/selections/${t.id}/odds`, { odds: 50000 });
    const fresh = fullMatch(env.ctx, match2.id);
    assert.equal(sel(fresh, '1X2', '1').available, false);
    assert.equal((await single(alice, { id: t.id, odds: 50000 })).body.error.code, 'MARKET_CLOSED');
    await admin.send('delete', `/api/admin/selections/${t.id}/odds`);
    assert.equal(sel(fullMatch(env.ctx, match2.id), '1X2', '1').available, true);
    const audit = await admin.get('/api/admin/audit?targetType=selection');
    assert.deepEqual(audit.body.items.map((i) => i.action).slice(0, 3), ['odds.clear', 'odds.override', 'odds.override']);
  });

  test('my bets: open/settled lists, detail, others\' bets are 404', async () => {
    const list = await alice.get('/api/me/bets?status=open');
    assert.ok(list.body.items.length >= 4 && list.body.items.every((b) => b.status === 'open' && b.legs.length >= 1));
    const id = list.body.items[0].id;
    assert.equal((await alice.get(`/api/me/bets/${id}`)).body.bet.id, id);
    const eve = await registerClient(env.app, 'eve_snoop');
    assert.equal((await eve.get(`/api/me/bets/${id}`)).status, 404);
    assert.equal((await alice.get('/api/me/bets?status=settled')).body.items.length, 0);
  });
});

describe('settlement', () => {
  let env;
  let admin;
  let punter;
  before(async () => {
    env = setup({ clockStart: Date.UTC(2026, 5, 1, 12) });
    env.ctx.scheduler.ensureFixtures();
    admin = await createAdminAgent(env.ctx, env.app);
    punter = await registerClient(env.app, 'punter');
    await admin.send('post', `/api/admin/users/${punter.user.id}/balance`, { direction: 'credit', amount: 200000, reason: 'test funds', confirm: true });
  });
  after(() => env.close());

  async function betOnEverySelection(matchId) {
    const m = fullMatch(env.ctx, matchId);
    const placed = [];
    for (const mk of m.markets) {
      for (const s of mk.selections) {
        if (!s.available) continue;
        const res = await single(punter, s, 50);
        assert.equal(res.status, 201, `${mk.type} ${s.key}: ${JSON.stringify(res.body)}`);
        placed.push({ bet: res.body.bet, type: mk.type, line: mk.line, key: s.key, odds: s.odds });
      }
    }
    return placed;
  }

  function assertSettled(placed, score) {
    for (const p of placed) {
      const row = env.ctx.db.prepare('SELECT status, payout FROM bets WHERE id = ?').get(p.bet.id);
      const want = resolve(p.type, p.line, p.key, score);
      const tag = `${p.type}${p.line ?? ''} ${p.key} @ ${score.ht}/${score.ft}`;
      assert.equal(row.status, want, tag);
      if (want === 'won') assert.equal(row.payout, Math.floor((50 * p.odds) / 100), tag);
      if (want === 'void') assert.equal(row.payout, 50, tag);
      if (want === 'lost') assert.equal(row.payout, 0, tag);
    }
  }

  test('a bet on every selection of a match (HT 1-0, FT 2-1) settles exactly as the market rules say', async () => {
    const matchId = matchList(env.ctx)[0].id;
    const placed = await betOnEverySelection(matchId);
    assert.ok(placed.length >= 70, `placed ${placed.length}`);
    const balanceBefore = balanceOf(env.ctx, punter.user.id);
    const res = await admin.send('post', `/api/admin/matches/${matchId}/result`, { home: 2, away: 1, htHome: 1, htAway: 0 });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assertSettled(placed, { ht: [1, 0], ft: [2, 1] });
    const won = placed.filter((p) => resolve(p.type, p.line, p.key, { ht: [1, 0], ft: [2, 1] }) === 'won');
    const expected = won.reduce((s, p) => s + Math.floor((50 * p.odds) / 100), 0);
    assert.equal(balanceOf(env.ctx, punter.user.id), balanceBefore + expected);
    assert.deepEqual(checkLedger(env.ctx.db).problems, []);
    const markets = env.ctx.db.prepare('SELECT DISTINCT status FROM markets WHERE match_id = ?').pluck().all(matchId);
    assert.deepEqual(markets, ['settled']);
  });

  test('a high-scoring draw (HT 0-0, FT 5-5): CS other, DNB void refunds, AH and team totals', async () => {
    const matchId = matchList(env.ctx)[0].id;
    const placed = await betOnEverySelection(matchId);
    await admin.send('post', `/api/admin/matches/${matchId}/result`, { home: 5, away: 5, htHome: 0, htAway: 0 });
    assertSettled(placed, { ht: [0, 0], ft: [5, 5] });
    const refunds = env.ctx.db
      .prepare("SELECT COUNT(*) FROM ledger WHERE type = 'bet_refund' AND reference_id IN (SELECT id FROM bets WHERE status = 'void')")
      .pluck()
      .get();
    assert.equal(refunds, 2, 'both DNB bets refunded');
    assert.deepEqual(checkLedger(env.ctx.db).problems, []);
  });

  test('settlement is idempotent: running it again books nothing', () => {
    const { db, settlement } = env.ctx;
    const finished = db.prepare("SELECT id FROM matches WHERE status = 'finished'").pluck().all();
    const rows = db.prepare('SELECT COUNT(*) FROM ledger').pluck().get();
    for (const id of finished) {
      const r = settlement.settleMatch(id);
      assert.deepEqual(r.bets, []);
    }
    assert.equal(db.prepare('SELECT COUNT(*) FROM ledger').pluck().get(), rows);
  });

  test('automatic settlement when the simulated match ends', async () => {
    const m = fullMatch(env.ctx, matchList(env.ctx)[0].id);
    const legs = ['1', 'X', '2'].map((k) => sel(m, '1X2', k));
    const bets = [];
    for (const s of legs) bets.push((await single(punter, s, 100)).body.bet);
    const row = env.ctx.db.prepare('SELECT kickoff_at FROM matches WHERE id = ?').get(m.id);
    env.clock.set(row.kickoff_at);
    env.ctx.scheduler.tick();
    env.clock.set(row.kickoff_at + 10 * 60_000 + 1);
    env.ctx.scheduler.tick();
    const statuses = bets.map((b) => env.ctx.db.prepare('SELECT status FROM bets WHERE id = ?').pluck().get(b.id));
    assert.equal(statuses.filter((s) => s === 'won').length, 1, statuses.join(','));
    assert.equal(statuses.filter((s) => s === 'lost').length, 2);
    assert.ok(env.ctx.db.prepare('SELECT settled_at FROM matches WHERE id = ?').pluck().get(m.id) > 0);
  });

  test('multiples: a lost leg settles at once; a void match counts its leg as 1.00; all void → refund', async () => {
    const [m1, m2, m3] = matchList(env.ctx).slice(0, 3).map((x) => fullMatch(env.ctx, x.id));
    const a = sel(m1, '1X2', '1');
    const b2 = sel(m2, '1X2', '1');
    const c = sel(m3, '1X2', '1');
    const mk = (legs) => bet(punter, { type: 'multiple', stake: 100, selections: legs.map((s) => ({ selectionId: s.id, odds: s.odds })) });
    const lostEarly = (await mk([a, b2])).body.bet;
    const withVoid = (await mk([b2, c])).body.bet;

    await admin.send('post', `/api/admin/matches/${m1.id}/result`, { home: 0, away: 1, htHome: 0, htAway: 0 });
    assert.equal(env.ctx.db.prepare('SELECT status FROM bets WHERE id = ?').pluck().get(lostEarly.id), 'lost', 'lost leg → bet lost while m2 still open');

    const v = await admin.send('post', `/api/admin/matches/${m2.id}/void`, { reason: 'test void' });
    assert.equal(v.status, 200);
    assert.equal(env.ctx.db.prepare('SELECT status FROM bets WHERE id = ?').pluck().get(withVoid.id), 'open', 'other leg still pending');
    await admin.send('post', `/api/admin/matches/${m3.id}/result`, { home: 3, away: 0, htHome: 1, htAway: 0 });
    const settled = env.ctx.db.prepare('SELECT status, payout FROM bets WHERE id = ?').get(withVoid.id);
    assert.deepEqual(settled, { status: 'won', payout: Math.floor((100 * c.odds) / 100) }, 'void leg counted as 1.00');

    // Single on a voided match is refunded.
    const m4 = fullMatch(env.ctx, matchList(env.ctx)[0].id);
    const s4 = sel(m4, 'BTTS', 'yes');
    const single4 = (await single(punter, s4, 70)).body.bet;
    const before = balanceOf(env.ctx, punter.user.id);
    await admin.send('post', `/api/admin/matches/${m4.id}/void`, { reason: 'abandoned' });
    assert.equal(env.ctx.db.prepare('SELECT status FROM bets WHERE id = ?').pluck().get(single4.id), 'void');
    assert.equal(balanceOf(env.ctx, punter.user.id), before + 70);
    assert.deepEqual(checkLedger(env.ctx.db).problems, []);
  });

  test('result override re-settles: winners debited, losers credited; debits capped at balance with audit', async () => {
    const m = fullMatch(env.ctx, matchList(env.ctx)[0].id);
    const winner = await registerClient(env.app, 'lucky');
    const loser = await registerClient(env.app, 'unlucky');
    const home = sel(m, '1X2', '1');
    const away = sel(m, '1X2', '2');
    const wb = (await single(winner, home, 500)).body.bet;
    const lb = (await single(loser, away, 500)).body.bet;
    await admin.send('post', `/api/admin/matches/${m.id}/result`, { home: 2, away: 0, htHome: 1, htAway: 0 });
    const won = Math.floor((500 * home.odds) / 100);
    assert.equal(balanceOf(env.ctx, winner.user.id), won);
    assert.equal(balanceOf(env.ctx, loser.user.id), 0);

    // The winner spends part of the winnings (admin debit stands in for losing other bets).
    const spend = won - 100;
    await admin.send('post', `/api/admin/users/${winner.user.id}/balance`, { direction: 'debit', amount: spend, reason: 'spent', confirm: true });

    const res = await admin.send('post', `/api/admin/matches/${m.id}/result`, { home: 0, away: 2, htHome: 0, htAway: 1 });
    assert.equal(res.status, 200);
    assert.equal(env.ctx.db.prepare('SELECT status FROM bets WHERE id = ?').pluck().get(wb.id), 'lost');
    assert.equal(env.ctx.db.prepare('SELECT status FROM bets WHERE id = ?').pluck().get(lb.id), 'won');
    assert.equal(balanceOf(env.ctx, winner.user.id), 0, 'never below zero');
    assert.equal(balanceOf(env.ctx, loser.user.id), Math.floor((500 * away.odds) / 100));
    assert.deepEqual(res.body.shortfalls.map((s) => [s.betId, s.shortfall]), [[wb.id, spend]]);
    const audit = await admin.get(`/api/admin/audit?action=match.result&targetId=${m.id}`);
    assert.equal(audit.body.items[0].payload.shortfalls[0].shortfall, spend);
    assert.deepEqual(checkLedger(env.ctx.db).problems, []);

    // Flip back: the winner gets back what was actually taken, the other user is debited again.
    await admin.send('post', `/api/admin/matches/${m.id}/result`, { home: 2, away: 0, htHome: 1, htAway: 0 });
    assert.equal(balanceOf(env.ctx, winner.user.id), 100);
    assert.equal(env.ctx.db.prepare('SELECT status FROM bets WHERE id = ?').pluck().get(wb.id), 'won');
    assert.deepEqual(checkLedger(env.ctx.db).problems, []);
  });

  test('admin match views: list, detail with liability, manual match, validation', async () => {
    env.ctx.scheduler.ensureFixtures(); // earlier tests finished matches without a scheduler tick
    const list = await admin.get('/api/admin/matches?status=scheduled');
    assert.ok(list.body.items.length >= 10);
    const m = fullMatch(env.ctx, list.body.items[0].id);
    const s = sel(m, '1X2', 'X');
    await single(punter, s, 200);
    const detail = await admin.get(`/api/admin/matches/${m.id}`);
    const l = detail.body.liability.find((x) => x.selectionId === s.id);
    assert.deepEqual([l.singles, l.singlesStake, l.singlesPotential], [1, 200, Math.floor((200 * s.odds) / 100)]);

    const teams = (await admin.get('/api/admin/teams')).body.teams;
    assert.equal(teams.length, 40);
    const busy = new Set(env.ctx.db.prepare("SELECT home_team_id FROM matches WHERE status IN ('scheduled','live') UNION SELECT away_team_id FROM matches WHERE status IN ('scheduled','live')").pluck().all());
    const free = teams.filter((t) => !busy.has(t.id));
    const created = await admin.send('post', '/api/admin/matches', { homeTeamId: free[0].id, awayTeamId: free[1].id, kickoffAt: env.clock.now() + 3600_000 });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.match.markets.length, 22);
    const dup = await admin.send('post', '/api/admin/matches', { homeTeamId: free[0].id, awayTeamId: free[2].id, kickoffAt: env.clock.now() + 3600_000 });
    assert.equal(dup.body.error.code, 'TEAM_BUSY');
    const bad = await admin.send('post', `/api/admin/matches/${m.id}/result`, { home: 1, away: 0, htHome: 2, htAway: 0 });
    assert.equal(bad.body.error.code, 'HT_GT_FT');
  });
});
