// Bet placement. Everything is validated against the server's own state inside one BEGIN IMMEDIATE
// transaction; the client's odds are only used to detect a price change.
import { badRequest, conflict, forbidden, unprocessable } from '../lib/errors.js';
import { multipleOdds, payoutFor } from '../lib/money.js';

const BIG_BET = 5_000;

export function createBettingService({ db, tx, clock, settings, ledger, bus }) {
  const q = {
    user: db.prepare('SELECT id, status, balance FROM users WHERE id = ?'),
    existing: db.prepare('SELECT * FROM bets WHERE user_id = ? AND idempotency_key = ?'),
    legsOf: db.prepare('SELECT selection_id FROM bet_selections WHERE bet_id = ? ORDER BY id'),
    insertBet: db.prepare(
      `INSERT INTO bets (user_id, type, stake, total_odds, potential_win, status, idempotency_key, created_at)
       VALUES (@userId, @type, @stake, @totalOdds, @potential, 'open', @key, @now) RETURNING id`,
    ),
    insertLeg: db.prepare(
      'INSERT INTO bet_selections (bet_id, selection_id, match_id, odds_at_placement) VALUES (?, ?, ?, ?)',
    ),
  };

  function loadSelections(ids) {
    const ph = ids.map(() => '?').join(',');
    return db
      .prepare(
        `SELECT s.id, s.key, s.odds, s.manual_odds, s.available, s.result,
                mk.id AS market_id, mk.status AS market_status, mk.type, mk.line,
                m.id AS match_id, m.status AS match_status, m.suspended_until
           FROM selections s JOIN markets mk ON mk.id = s.market_id JOIN matches m ON m.id = mk.match_id
          WHERE s.id IN (${ph})`,
      )
      .all(...ids);
  }

  /**
   * @param {number} userId
   * @param {{ type: 'single'|'multiple', stake: number, selections: {selectionId:number, odds:number}[],
   *           acceptOddsChanges?: boolean, idempotencyKey: string }} input
   * @returns {{ bet: object, replay: boolean, oddsChanged: boolean }}
   */
  function placeBet(userId, input) {
    const { type, stake, selections, acceptOddsChanges = false, idempotencyKey } = input;
    return tx(() => {
      // Idempotency: the same key returns the original bet; a different body with the same key is a conflict.
      const prior = q.existing.get(userId, idempotencyKey);
      if (prior) {
        const priorIds = q.legsOf.pluck().all(prior.id);
        const sameBody =
          prior.type === type &&
          prior.stake === stake &&
          priorIds.length === selections.length &&
          selections.every((s, i) => s.selectionId === priorIds[i]);
        if (!sameBody) throw conflict('IDEMPOTENCY_CONFLICT', 'This idempotency key was used for a different bet');
        return { bet: getBet(userId, prior.id), replay: true, oddsChanged: false };
      }

      const user = q.user.get(userId);
      if (!user || user.status !== 'active') throw forbidden('ACCOUNT_BLOCKED', 'Account blocked');

      const s = settings.getAll();
      const n = selections.length;
      if (type === 'single' && n !== 1) throw badRequest('SINGLE_NEEDS_ONE', 'A single needs exactly one selection');
      if (type === 'multiple' && (n < 2 || n > s.max_selections)) {
        throw badRequest('MULTIPLE_SIZE', `A multiple needs 2–${s.max_selections} selections`, { max: s.max_selections });
      }
      const ids = selections.map((x) => x.selectionId);
      if (new Set(ids).size !== n) throw badRequest('DUPLICATE_SELECTION', 'Same selection twice');
      if (stake < s.min_stake) throw unprocessable('STAKE_TOO_LOW', 'Stake below minimum', { min: s.min_stake });
      if (stake > s.max_stake) throw unprocessable('STAKE_TOO_HIGH', 'Stake above maximum', { max: s.max_stake });

      const rows = loadSelections(ids);
      if (rows.length !== n) throw unprocessable('SELECTION_NOT_FOUND', 'Unknown selection');
      const byId = new Map(rows.map((r) => [r.id, r]));
      const matches = new Set(rows.map((r) => r.match_id));
      if (matches.size !== n) throw unprocessable('SAME_MATCH', 'A multiple cannot contain two selections from the same match');

      const now = clock.now();
      const closed = [];
      const changes = [];
      for (const sel of selections) {
        const r = byId.get(sel.selectionId);
        const open =
          r.market_status === 'open' &&
          (r.match_status === 'scheduled' || r.match_status === 'live') &&
          !(r.suspended_until != null && r.suspended_until > now) &&
          r.available === 1 &&
          r.result === 'pending';
        if (!open) closed.push(r.id);
        const current = r.manual_odds ?? r.odds;
        if (current !== sel.odds) changes.push({ selectionId: r.id, odds: current, available: open });
      }
      if (closed.length) throw unprocessable('MARKET_CLOSED', 'A selection is not available right now', { selectionIds: closed });
      if (changes.length && !acceptOddsChanges) {
        throw conflict('ODDS_CHANGED', 'Odds have changed', { changes });
      }

      const legOdds = selections.map((x) => {
        const r = byId.get(x.selectionId);
        return r.manual_odds ?? r.odds;
      });
      const totalOdds = type === 'single' ? BigInt(legOdds[0]) : multipleOdds(legOdds);
      const potential = payoutFor(stake, totalOdds);
      if (potential > BigInt(s.max_payout)) {
        const maxStake = Number((BigInt(s.max_payout) * 100n) / totalOdds);
        throw unprocessable('MAX_PAYOUT_EXCEEDED', 'Potential win above the maximum payout', {
          maxPayout: s.max_payout,
          maxStake,
        });
      }

      const betId = q.insertBet.get({
        userId,
        type,
        stake,
        totalOdds: Number(totalOdds),
        potential: Number(potential),
        key: idempotencyKey,
        now,
      }).id;
      selections.forEach((x, i) => q.insertLeg.run(betId, x.selectionId, byId.get(x.selectionId).match_id, legOdds[i]));
      ledger.apply({ userId, amount: -stake, type: 'bet_stake', refType: 'bet', refId: betId, reason: `Bet #${betId}` });

      const bet = getBet(userId, betId);
      tx.afterCommit(() => {
        bus.emit('bet:placed', { userId, bet });
        if (stake >= BIG_BET) bus.emit('admin:activity', { kind: 'bet', userId, betId, stake, potential: bet.potentialWin });
      });
      return { bet, replay: false, oddsChanged: changes.length > 0 };
    });
  }

  // ───────────── read side ─────────────

  const BET_COLS = `b.id, b.user_id, b.type, b.stake, b.total_odds, b.potential_win, b.payout, b.status,
                    b.created_at, b.settled_at`;

  function legsFor(betIds) {
    if (!betIds.length) return new Map();
    const ph = betIds.map(() => '?').join(',');
    const rows = db
      .prepare(
        `SELECT bs.bet_id, bs.selection_id, bs.odds_at_placement, bs.result,
                s.key, mk.type, mk.line, m.id AS match_id, m.status AS match_status, m.minute,
                m.home_goals, m.away_goals, m.kickoff_at, m.league_name,
                th.name AS home_name, ta.name AS away_name
           FROM bet_selections bs
           JOIN selections s ON s.id = bs.selection_id
           JOIN markets mk ON mk.id = s.market_id
           JOIN matches m ON m.id = bs.match_id
           JOIN teams th ON th.id = m.home_team_id JOIN teams ta ON ta.id = m.away_team_id
          WHERE bs.bet_id IN (${ph}) ORDER BY bs.id`,
      )
      .all(...betIds);
    const map = new Map();
    for (const r of rows) {
      if (!map.has(r.bet_id)) map.set(r.bet_id, []);
      map.get(r.bet_id).push({
        selectionId: r.selection_id,
        odds: r.odds_at_placement,
        result: r.result,
        market: { type: r.type, line: r.line, key: r.key },
        match: {
          id: r.match_id,
          league: r.league_name,
          home: r.home_name,
          away: r.away_name,
          status: r.match_status,
          minute: r.minute,
          score: [r.home_goals, r.away_goals],
          kickoffAt: r.kickoff_at,
        },
      });
    }
    return map;
  }

  const betJson = (b, legs) => ({
    id: b.id,
    userId: b.user_id,
    type: b.type,
    stake: b.stake,
    totalOdds: b.total_odds,
    potentialWin: b.potential_win,
    payout: b.payout,
    status: b.status,
    createdAt: b.created_at,
    settledAt: b.settled_at,
    legs: legs ?? [],
  });

  function getBet(userId, betId) {
    const b = db.prepare(`SELECT ${BET_COLS} FROM bets b WHERE b.id = ? AND (? IS NULL OR b.user_id = ?)`).get(betId, userId, userId);
    if (!b) return null;
    return betJson(b, legsFor([b.id]).get(b.id));
  }

  /**
   * @param {{ userId?: number, status?: 'open'|'settled'|'won'|'lost'|'void', matchId?: number,
   *           before?: number, limit?: number }} f
   */
  function listBets({ userId, status, matchId, before, limit = 30 }) {
    const where = [];
    const p = { limit: limit + 1 };
    if (userId) (where.push('b.user_id = @userId'), (p.userId = userId));
    if (status === 'settled') where.push("b.status <> 'open'");
    else if (status) (where.push('b.status = @status'), (p.status = status));
    if (matchId) (where.push('b.id IN (SELECT bet_id FROM bet_selections WHERE match_id = @matchId)'), (p.matchId = matchId));
    if (before) (where.push('b.id < @before'), (p.before = before));
    const rows = db
      .prepare(`SELECT ${BET_COLS} FROM bets b ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY b.id DESC LIMIT @limit`)
      .all(p);
    const hasMore = rows.length > limit;
    if (hasMore) rows.pop();
    const legs = legsFor(rows.map((r) => r.id));
    return { items: rows.map((r) => betJson(r, legs.get(r.id))), nextBefore: hasMore ? rows[rows.length - 1].id : null };
  }

  return { placeBet, getBet, listBets };
}
