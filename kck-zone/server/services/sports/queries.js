// Read side of sports: public JSON shapes for the API and sockets.
import { MAIN_MARKETS, marketCatalogue } from '../odds/markets.js';

const CATALOGUE_ORDER = new Map(marketCatalogue().map((m, i) => [`${m.type}:${m.line ?? ''}`, i]));
const KEY_ORDER = new Map(
  marketCatalogue().map((m) => [`${m.type}:${m.line ?? ''}`, new Map(m.keys.map((k, i) => [k, i]))]),
);

export function createSportsQueries({ db, clock }) {
  const MATCH_COLS = `m.id, m.league_name, m.kickoff_at, m.status, m.minute, m.home_goals, m.away_goals,
    m.ht_home_goals, m.ht_away_goals, m.suspended_until, m.source, m.settled_at,
    th.id AS home_id, th.name AS home_name, th.short_name AS home_short,
    ta.id AS away_id, ta.name AS away_name, ta.short_name AS away_short`;

  const matchJson = (r) => ({
    id: r.id,
    league: r.league_name,
    home: { id: r.home_id, name: r.home_name, short: r.home_short },
    away: { id: r.away_id, name: r.away_name, short: r.away_short },
    kickoffAt: r.kickoff_at,
    status: r.status,
    minute: r.minute,
    score: [r.home_goals, r.away_goals],
    ht: r.ht_home_goals == null ? null : [r.ht_home_goals, r.ht_away_goals],
    suspendedUntil: r.suspended_until,
    settled: r.settled_at != null,
  });

  const marketRows = (matchIds) => {
    if (!matchIds.length) return [];
    const ph = matchIds.map(() => '?').join(',');
    return db
      .prepare(
        `SELECT mk.id AS market_id, mk.match_id, mk.type, mk.line, mk.status AS market_status,
                s.id AS selection_id, s.key, COALESCE(s.manual_odds, s.odds) AS odds, s.available, s.result,
                s.manual_odds IS NOT NULL AS manual
           FROM markets mk JOIN selections s ON s.market_id = mk.id
          WHERE mk.match_id IN (${ph})
          ORDER BY mk.id, s.id`,
      )
      .all(...matchIds);
  };

  /** Group selection rows into markets in catalogue order. */
  function groupMarkets(rows, filter = () => true) {
    const markets = new Map();
    for (const r of rows) {
      if (!filter(r)) continue;
      let mk = markets.get(r.market_id);
      if (!mk) {
        mk = { id: r.market_id, matchId: r.match_id, type: r.type, line: r.line, status: r.market_status, selections: [] };
        markets.set(r.market_id, mk);
      }
      mk.selections.push({
        id: r.selection_id,
        key: r.key,
        odds: r.odds,
        available: r.available === 1,
        manual: r.manual === 1,
        result: r.result,
      });
    }
    const list = [...markets.values()];
    for (const mk of list) {
      const order = KEY_ORDER.get(`${mk.type}:${mk.line ?? ''}`);
      if (order) mk.selections.sort((a, b) => order.get(a.key) - order.get(b.key));
    }
    return list.sort(
      (a, b) =>
        (CATALOGUE_ORDER.get(`${a.type}:${a.line ?? ''}`) ?? 999) - (CATALOGUE_ORDER.get(`${b.type}:${b.line ?? ''}`) ?? 999),
    );
  }

  const isMainRow = (r) => MAIN_MARKETS.some((m) => m.type === r.type && m.line === r.line);

  /**
   * @param {{ status: 'live'|'upcoming'|'finished', league?: string, limit?: number }} f
   */
  function listMatches({ status, league, limit = 100 }) {
    const where = [];
    const params = { limit };
    if (status === 'live') where.push("m.status = 'live'");
    else if (status === 'upcoming') where.push("m.status = 'scheduled'");
    else where.push("m.status IN ('finished','void')");
    if (league) (where.push('m.league_name = @league'), (params.league = league));
    const order = status === 'finished' ? 'm.kickoff_at DESC' : 'm.kickoff_at ASC';
    const rows = db
      .prepare(
        `SELECT ${MATCH_COLS},
                (SELECT COUNT(*) FROM markets x WHERE x.match_id = m.id) AS market_count
           FROM matches m JOIN teams th ON th.id = m.home_team_id JOIN teams ta ON ta.id = m.away_team_id
          WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT @limit`,
      )
      .all(params);
    const markets = groupMarkets(marketRows(rows.map((r) => r.id)), isMainRow);
    const byMatch = new Map();
    for (const mk of markets) {
      if (!byMatch.has(mk.matchId)) byMatch.set(mk.matchId, []);
      byMatch.get(mk.matchId).push(mk);
    }
    return rows.map((r) => ({ ...matchJson(r), marketCount: r.market_count, markets: byMatch.get(r.id) ?? [] }));
  }

  function getMatch(id) {
    const r = db
      .prepare(
        `SELECT ${MATCH_COLS} FROM matches m JOIN teams th ON th.id = m.home_team_id JOIN teams ta ON ta.id = m.away_team_id
          WHERE m.id = ?`,
      )
      .get(id);
    if (!r) return null;
    const events = db
      .prepare("SELECT minute, type, team FROM match_events WHERE match_id = ? AND type IN ('goal','ht','ft') ORDER BY minute, seq")
      .all(id);
    return { ...matchJson(r), markets: groupMarkets(marketRows([id])), events };
  }

  function leagues() {
    return db
      .prepare(
        `SELECT league_name AS name,
                SUM(status = 'live') AS live, SUM(status = 'scheduled') AS upcoming
           FROM matches GROUP BY league_name ORDER BY league_name`,
      )
      .all();
  }

  function selectionHistory(selectionId) {
    return db
      .prepare('SELECT odds, created_at AS at FROM odds_history WHERE selection_id = ? ORDER BY id DESC LIMIT 50')
      .all(selectionId)
      .reverse();
  }

  return { listMatches, getMatch, leagues, selectionHistory, now: () => clock.now() };
}
