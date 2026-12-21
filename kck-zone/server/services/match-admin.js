// Admin actions on matches/markets/selections. Every action writes the audit log in the same transaction.
import { badRequest, conflict, notFound, unprocessable } from '../lib/errors.js';

export function createMatchAdmin({ db, tx, clock, audit, engine, scheduler, settlement, bus }) {
  const q = {
    match: db.prepare('SELECT * FROM matches WHERE id = ?'),
    market: db.prepare('SELECT * FROM markets WHERE id = ?'),
    selection: db.prepare(
      'SELECT s.*, mk.match_id FROM selections s JOIN markets mk ON mk.id = s.market_id WHERE s.id = ?',
    ),
    team: db.prepare('SELECT * FROM teams WHERE id = ?'),
    busy: db.prepare(
      "SELECT COUNT(*) FROM matches WHERE status IN ('scheduled','live') AND (home_team_id IN (@h, @a) OR away_team_id IN (@h, @a))",
    ),
    event: db.prepare(
      `INSERT INTO match_events (match_id, minute, seq, type, payload_json, created_at)
       VALUES (@id, @minute, (SELECT COALESCE(MAX(seq), 0) + 1 FROM match_events WHERE match_id = @id AND minute = @minute),
               @type, @payload, @now)`,
    ),
  };

  const requireMatch = (id) => {
    const m = q.match.get(id);
    if (!m) throw notFound('MATCH_NOT_FOUND', 'Match not found');
    return m;
  };

  function announce(matchId) {
    const m = q.match.get(matchId);
    tx.afterCommit(() =>
      bus.emit('match:update', {
        id: m.id,
        status: m.status,
        minute: m.minute,
        score: [m.home_goals, m.away_goals],
        ht: m.ht_home_goals == null ? null : [m.ht_home_goals, m.ht_away_goals],
        suspendedUntil: m.suspended_until,
      }),
    );
  }

  function createManualMatch({ homeTeamId, awayTeamId, kickoffAt }, adminId, ip) {
    return tx(() => {
      if (homeTeamId === awayTeamId) throw badRequest('SAME_TEAM', 'Home and away must differ');
      if (!q.team.get(homeTeamId) || !q.team.get(awayTeamId)) throw notFound('TEAM_NOT_FOUND', 'Team not found');
      if (kickoffAt < clock.now() + 60_000) throw badRequest('KICKOFF_TOO_SOON', 'Kickoff must be at least 1 minute ahead');
      if (q.busy.pluck().get({ h: homeTeamId, a: awayTeamId }) > 0) {
        throw conflict('TEAM_BUSY', 'One of the teams already has an upcoming or live match');
      }
      const id = scheduler.createMatch({ homeTeamId, awayTeamId, kickoffAt, source: 'manual' });
      audit.log({ adminId, action: 'match.create', targetType: 'match', targetId: id, payload: { homeTeamId, awayTeamId, kickoffAt }, ip });
      return id;
    });
  }

  /**
   * Set or override the final result. A scheduled/live match is finished immediately; a settled match is
   * re-settled (winners and losers are corrected through the ledger).
   */
  function setResult(matchId, { home, away, htHome, htAway }, adminId, ip) {
    if (htHome > home || htAway > away) throw badRequest('HT_GT_FT', 'Half-time score cannot exceed full-time score');
    return tx(() => {
      const before = requireMatch(matchId);
      if (before.status === 'void') throw unprocessable('MATCH_VOID', 'Match is void');
      db.prepare(
        `UPDATE matches SET status = 'finished', minute = 90, home_goals = ?, away_goals = ?, ht_home_goals = ?,
                ht_away_goals = ?, suspended_until = NULL, result_overridden = ? WHERE id = ?`,
      ).run(home, away, htHome, htAway, before.status === 'finished' ? 1 : 0, matchId);
      q.event.run({ id: matchId, minute: 90, type: 'result_override', payload: JSON.stringify({ home, away, htHome, htAway }), now: clock.now() });
      const result = settlement.settleMatch(matchId);
      audit.log({
        adminId,
        action: 'match.result',
        targetType: 'match',
        targetId: matchId,
        payload: {
          before: { status: before.status, score: [before.home_goals, before.away_goals], ht: [before.ht_home_goals, before.ht_away_goals] },
          after: { score: [home, away], ht: [htHome, htAway] },
          betsChanged: result.bets.length,
          shortfalls: result.shortfalls,
        },
        ip,
      });
      announce(matchId);
      if (before.status !== 'finished') tx.afterCommit(() => bus.emit('match:list', { added: [], removed: [matchId] }));
      return result;
    });
  }

  function voidMatch(matchId, reason, adminId, ip) {
    return tx(() => {
      const before = requireMatch(matchId);
      if (before.status === 'void') throw unprocessable('MATCH_VOID', 'Match is already void');
      db.prepare("UPDATE matches SET status = 'void', suspended_until = NULL WHERE id = ?").run(matchId);
      db.prepare("UPDATE markets SET status = 'void' WHERE match_id = ?").run(matchId);
      q.event.run({ id: matchId, minute: before.minute, type: 'void', payload: JSON.stringify({ reason }), now: clock.now() });
      const result = settlement.settleMatch(matchId);
      audit.log({
        adminId,
        action: 'match.void',
        targetType: 'match',
        targetId: matchId,
        payload: { reason, previousStatus: before.status, betsChanged: result.bets.length, shortfalls: result.shortfalls },
        ip,
      });
      announce(matchId);
      tx.afterCommit(() => bus.emit('match:list', { added: [], removed: [matchId] }));
      return result;
    });
  }

  function setMatchSuspended(matchId, suspended, adminId, ip) {
    return tx(() => {
      const m = requireMatch(matchId);
      if (m.status !== 'scheduled' && m.status !== 'live') throw unprocessable('MATCH_CLOSED', 'Match is not open');
      db.prepare("UPDATE markets SET admin_suspended = ? WHERE match_id = ? AND status NOT IN ('settled','void')").run(suspended ? 1 : 0, matchId);
      engine.reprice(matchId);
      audit.log({ adminId, action: suspended ? 'match.suspend' : 'match.reopen', targetType: 'match', targetId: matchId, ip });
    });
  }

  function setMarketSuspended(marketId, suspended, adminId, ip) {
    return tx(() => {
      const mk = q.market.get(marketId);
      if (!mk) throw notFound('MARKET_NOT_FOUND', 'Market not found');
      if (mk.status === 'settled' || mk.status === 'void') throw unprocessable('MARKET_CLOSED', 'Market is already settled');
      db.prepare('UPDATE markets SET admin_suspended = ? WHERE id = ?').run(suspended ? 1 : 0, marketId);
      engine.reprice(mk.match_id);
      audit.log({ adminId, action: suspended ? 'market.suspend' : 'market.reopen', targetType: 'market', targetId: marketId, ip });
      return q.market.get(marketId);
    });
  }

  function setManualOdds(selectionId, odds, adminId, ip) {
    return tx(() => {
      const s = q.selection.get(selectionId);
      if (!s) throw notFound('SELECTION_NOT_FOUND', 'Selection not found');
      db.prepare('UPDATE selections SET manual_odds = ? WHERE id = ?').run(odds, selectionId);
      engine.reprice(s.match_id);
      audit.log({
        adminId,
        action: odds == null ? 'odds.clear' : 'odds.override',
        targetType: 'selection',
        targetId: selectionId,
        payload: { previousManual: s.manual_odds, engineOdds: s.odds, manualOdds: odds },
        ip,
      });
      return q.selection.get(selectionId);
    });
  }

  /** Per-selection liability of open bets on a match. */
  function liability(matchId) {
    return db
      .prepare(
        `SELECT bs.selection_id AS selectionId,
                SUM(b.type = 'single') AS singles,
                COALESCE(SUM(CASE WHEN b.type = 'single' THEN b.stake END), 0) AS singlesStake,
                COALESCE(SUM(CASE WHEN b.type = 'single' THEN b.potential_win END), 0) AS singlesPotential,
                SUM(b.type = 'multiple') AS multiples,
                COALESCE(SUM(CASE WHEN b.type = 'multiple' THEN b.potential_win END), 0) AS multiplesPotential
           FROM bet_selections bs JOIN bets b ON b.id = bs.bet_id
          WHERE bs.match_id = ? AND b.status = 'open'
          GROUP BY bs.selection_id`,
      )
      .all(matchId);
  }

  function listMatches({ status, league, from, to, page = 1, pageSize = 50 }) {
    const where = [];
    const p = { limit: pageSize, offset: (page - 1) * pageSize };
    if (status) (where.push('m.status = @status'), (p.status = status));
    if (league) (where.push('m.league_name = @league'), (p.league = league));
    if (from) (where.push('m.kickoff_at >= @from'), (p.from = from));
    if (to) (where.push('m.kickoff_at < @to'), (p.to = to));
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = db.prepare(`SELECT COUNT(*) FROM matches m ${w}`).pluck().get(p);
    const items = db
      .prepare(
        `SELECT m.id, m.league_name AS league, m.kickoff_at AS kickoffAt, m.status, m.minute, m.source,
                m.home_goals AS homeGoals, m.away_goals AS awayGoals, m.ht_home_goals AS htHome, m.ht_away_goals AS htAway,
                m.result_overridden AS overridden, m.settled_at AS settledAt,
                th.name AS home, ta.name AS away,
                (SELECT COUNT(DISTINCT bs.bet_id) FROM bet_selections bs JOIN bets b ON b.id = bs.bet_id
                  WHERE bs.match_id = m.id AND b.status = 'open') AS openBets
           FROM matches m JOIN teams th ON th.id = m.home_team_id JOIN teams ta ON ta.id = m.away_team_id
           ${w} ORDER BY CASE m.status WHEN 'live' THEN 0 WHEN 'scheduled' THEN 1 ELSE 2 END,
                    CASE WHEN m.status IN ('live','scheduled') THEN m.kickoff_at END ASC, m.kickoff_at DESC
          LIMIT @limit OFFSET @offset`,
      )
      .all(p);
    return { items, total, page, pageSize };
  }

  return { createManualMatch, setResult, voidMatch, setMatchSuspended, setMarketSuspended, setManualOdds, liability, listMatches };
}
