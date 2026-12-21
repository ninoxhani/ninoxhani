// Settlement and re-settlement.
//
// settleMatch(matchId) is the single entry point. It (re)computes every selection result of the match from
// its final state with the same `resolve` rules used for pricing, then re-evaluates every bet that has a
// leg on the match. It is idempotent by construction:
//   * a bet's target credit (won → payout, void → stake, lost/open → 0) is compared with what the ledger has
//     already credited for that bet; only the difference is booked;
//   * the first settlement uses bet_win / bet_refund (unique per bet in the DB), later corrections use
//     bet_resettle. Running it twice books nothing the second time.
// Re-settlement debits are capped at the user's balance (balance never < 0); the uncollected rest is
// reported back to the caller (admin) and written to the audit log there.
import { resolve } from './odds/markets.js';
import { multipleOdds, payoutFor } from '../lib/money.js';

const BIG_WIN = 10_000;

/**
 * Pure: outcome of a bet from its legs.
 * @param {{ type: string, stake: number }} bet
 * @param {{ odds: number, result: 'pending'|'won'|'lost'|'void' }[]} legs
 * @returns {{ status: 'open'|'won'|'lost'|'void', payout: number, credit: number, totalOdds: bigint|null }}
 */
export function betOutcome(bet, legs) {
  if (legs.some((l) => l.result === 'lost')) return { status: 'lost', payout: 0, credit: 0, totalOdds: null };
  if (legs.some((l) => l.result === 'pending')) return { status: 'open', payout: 0, credit: 0, totalOdds: null };
  if (legs.every((l) => l.result === 'void')) return { status: 'void', payout: bet.stake, credit: bet.stake, totalOdds: 100n };
  // Void legs count as 1.00; the total is recomputed with the same round-down rule as at placement.
  const total = bet.type === 'single' ? BigInt(legs[0].odds) : multipleOdds(legs.map((l) => (l.result === 'void' ? 100 : l.odds)));
  const payout = Number(payoutFor(bet.stake, total));
  return { status: 'won', payout, credit: payout, totalOdds: total };
}

export function createSettlementService({ db, tx, clock, ledger, bus, log = console }) {
  const q = {
    match: db.prepare('SELECT * FROM matches WHERE id = ?'),
    markets: db.prepare('SELECT * FROM markets WHERE match_id = ?'),
    selections: db.prepare('SELECT * FROM selections WHERE market_id = ?'),
    setSelection: db.prepare('UPDATE selections SET result = ? WHERE id = ?'),
    setMarket: db.prepare('UPDATE markets SET status = ? WHERE id = ?'),
    betsOnMatch: db.prepare('SELECT DISTINCT b.* FROM bets b JOIN bet_selections bs ON bs.bet_id = b.id WHERE bs.match_id = ?'),
    legs: db.prepare(
      `SELECT bs.id, bs.odds_at_placement AS odds, bs.result, bs.match_id, s.result AS selection_result,
              mk.status AS market_status
         FROM bet_selections bs JOIN selections s ON s.id = bs.selection_id JOIN markets mk ON mk.id = s.market_id
        WHERE bs.bet_id = ? ORDER BY bs.id`,
    ),
    setLeg: db.prepare('UPDATE bet_selections SET result = ? WHERE id = ?'),
    credited: db.prepare(
      `SELECT COALESCE(SUM(amount), 0) AS total, COUNT(*) AS n FROM ledger
        WHERE reference_type = 'bet' AND reference_id = ? AND type IN ('bet_win','bet_refund','bet_resettle')`,
    ),
    balance: db.prepare('SELECT balance FROM users WHERE id = ?'),
    setBet: db.prepare('UPDATE bets SET status = ?, payout = ?, settled_at = ? WHERE id = ?'),
    settledAt: db.prepare('UPDATE matches SET settled_at = ? WHERE id = ?'),
  };

  /** Recompute selection + market results of a finished or void match. */
  function resolveSelections(match) {
    const voided = match.status === 'void';
    const score = { ht: [match.ht_home_goals ?? 0, match.ht_away_goals ?? 0], ft: [match.home_goals, match.away_goals] };
    for (const mk of q.markets.all(match.id)) {
      const marketVoid = voided || mk.status === 'void';
      for (const s of q.selections.all(mk.id)) {
        const result = marketVoid ? 'void' : resolve(mk.type, mk.line, s.key, score);
        if (result !== s.result) q.setSelection.run(result, s.id);
      }
      const status = marketVoid ? 'void' : 'settled';
      if (mk.status !== status) q.setMarket.run(status, mk.id);
    }
  }

  /** Re-evaluate one bet and book the credit difference. Returns a summary or null when nothing changed. */
  function evaluateBet(bet, now) {
    const legs = q.legs.all(bet.id);
    for (const l of legs) {
      // A leg follows its selection's result once that selection's market is resolved.
      const resolved = l.market_status === 'settled' || l.market_status === 'void';
      const next = resolved ? l.selection_result : 'pending';
      if (next !== l.result) {
        q.setLeg.run(next, l.id);
        l.result = next;
      }
    }
    const out = betOutcome(bet, legs);
    const { total: credited, n: creditRows } = q.credited.get(bet.id);
    const delta = out.credit - credited;
    let shortfall = 0;

    if (delta !== 0) {
      if (creditRows === 0 && credited === 0 && delta > 0) {
        // First settlement of this bet.
        ledger.apply({
          userId: bet.user_id,
          amount: delta,
          type: out.status === 'void' ? 'bet_refund' : 'bet_win',
          refType: 'bet',
          refId: bet.id,
          reason: `Bet #${bet.id} ${out.status}`,
        });
      } else if (delta > 0) {
        ledger.apply({ userId: bet.user_id, amount: delta, type: 'bet_resettle', refType: 'bet', refId: bet.id, reason: `Bet #${bet.id} re-settled: ${out.status}` });
      } else {
        const bal = q.balance.get(bet.user_id).balance;
        const take = Math.min(-delta, bal);
        shortfall = -delta - take;
        if (take > 0) {
          ledger.apply({ userId: bet.user_id, amount: -take, type: 'bet_resettle', refType: 'bet', refId: bet.id, reason: `Bet #${bet.id} re-settled: ${out.status}` });
        }
      }
    }

    const newPayout = out.status === 'open' ? null : out.payout;
    const newSettledAt = out.status === 'open' ? null : bet.status === out.status && bet.settled_at ? bet.settled_at : now;
    if (bet.status !== out.status || bet.payout !== newPayout) {
      q.setBet.run(out.status, newPayout, newSettledAt, bet.id);
    } else if (delta === 0) {
      return null;
    }
    return { betId: bet.id, userId: bet.user_id, from: bet.status, to: out.status, payout: out.payout, delta, shortfall };
  }

  /**
   * Settle (or re-settle) every market and bet of a match. Runs inside tx (joins the caller's transaction).
   * @returns {{ bets: object[], shortfalls: object[] }}
   */
  function settleMatch(matchId) {
    return tx(() => {
      const match = q.match.get(matchId);
      if (!match) throw new Error(`match ${matchId} not found`);
      if (match.status !== 'finished' && match.status !== 'void') throw new Error(`match ${matchId} is not finished`);
      const now = clock.now();
      resolveSelections(match);
      const changed = [];
      for (const bet of q.betsOnMatch.all(matchId)) {
        const r = evaluateBet(bet, now);
        if (r) changed.push(r);
      }
      q.settledAt.run(now, matchId);
      const shortfalls = changed.filter((c) => c.shortfall > 0);
      if (shortfalls.length) log.warn?.(`[settlement] match ${matchId}: uncollected re-settlement debits`, shortfalls);
      tx.afterCommit(() => {
        for (const c of changed) {
          bus.emit('bet:settled', { userId: c.userId, betId: c.betId, status: c.to, payout: c.payout });
          if (c.to === 'won' && c.payout >= BIG_WIN) bus.emit('admin:activity', { kind: 'win', ...c });
        }
      });
      return { bets: changed, shortfalls };
    });
  }

  return { settleMatch, betOutcome };
}
