// Odds engine: turns a match state into stored markets/selections and announces the changes.
// All writes happen inside tx(); socket events are queued with afterCommit.
import { scoreDistribution, lambdasFromRatings, clampLambda } from '../odds/model.js';
import { marketCatalogue, marketProbabilities, isDecided, MARGIN_KEY, MAIN_MARKETS } from '../odds/markets.js';
import { priceSelection, keepsHouseEdge } from '../odds/pricing.js';
import { secureRandom } from '../../lib/rng.js';

const ODDS_HISTORY_KEEP = 50;
const isMain = (type, line) => MAIN_MARKETS.some((m) => m.type === type && m.line === line);

/** Model state of a match row. */
export function matchState(m) {
  return {
    lambdaHome: m.lambda_home,
    lambdaAway: m.lambda_away,
    minute: m.status === 'scheduled' ? 0 : m.minute,
    score: [m.home_goals, m.away_goals],
    htScore: m.ht_home_goals == null ? null : [m.ht_home_goals, m.ht_away_goals],
  };
}

export function createOddsEngine({ db, tx, clock, settings, bus }) {
  const q = {
    match: db.prepare('SELECT * FROM matches WHERE id = ?'),
    teams: db.prepare('SELECT * FROM teams WHERE id IN (?, ?)'),
    markets: db.prepare('SELECT * FROM markets WHERE match_id = ? ORDER BY id'),
    selections: db.prepare(
      `SELECT s.* FROM selections s JOIN markets mk ON mk.id = s.market_id WHERE mk.match_id = ? ORDER BY s.id`,
    ),
    insertMarket: db.prepare('INSERT INTO markets (match_id, type, line, status) VALUES (?, ?, ?, ?) RETURNING id'),
    insertSelection: db.prepare(
      `INSERT INTO selections (market_id, key, probability, odds, available, updated_at)
       VALUES (?, ?, ?, ?, ?, ?) RETURNING id`,
    ),
    updateSelection: db.prepare(
      'UPDATE selections SET probability = ?, odds = ?, available = ?, updated_at = ? WHERE id = ?',
    ),
    updateMarket: db.prepare('UPDATE markets SET status = ?, decided = ? WHERE id = ?'),
    history: db.prepare('INSERT INTO odds_history (selection_id, odds, created_at) VALUES (?, ?, ?)'),
    pruneHistory: db.prepare(
      `DELETE FROM odds_history WHERE selection_id = @sel AND id <= (
         SELECT id FROM odds_history WHERE selection_id = @sel ORDER BY id DESC LIMIT 1 OFFSET @keep)`,
    ),
    setLambdas: db.prepare('UPDATE matches SET lambda_home = ?, lambda_away = ? WHERE id = ?'),
  };

  const marginOf = (margins, type) => margins[MARGIN_KEY[type]];

  /** Create every market and selection for a new match (inside tx). */
  function createMarkets(matchId) {
    const match = q.match.get(matchId);
    const probs = marketProbabilities(scoreDistribution(matchState(match)));
    const margins = settings.get('margins');
    const now = clock.now();
    for (const m of probs) {
      const marketId = q.insertMarket.get(matchId, m.type, m.line, 'open').id;
      for (const key of m.keys) {
        const p = m.selections[key].p;
        const priced = priceSelection(p, marginOf(margins, m.type));
        const selId = q.insertSelection.get(marketId, key, p, priced.odds, priced.available ? 1 : 0, now).id;
        q.history.run(selId, priced.odds, now);
      }
    }
  }

  /**
   * Recompute all prices of a match from its current state and persist the differences (inside tx).
   * Market status rules:
   *   settled/void   → never touched here
   *   decided        → suspended for good (decided = 1)
   *   admin_suspended, goal window, finished → suspended
   *   otherwise      → open
   * @returns {{ changes: object[], statuses: object[] }}
   */
  function reprice(matchId) {
    const match = q.match.get(matchId);
    if (!match || match.status === 'void') return { changes: [], statuses: [] };
    const now = clock.now();
    const probs = marketProbabilities(scoreDistribution(matchState(match)));
    const byMarket = new Map(probs.map((p) => [`${p.type}:${p.line ?? ''}`, p]));
    const margins = settings.get('margins');
    const goalWindow = match.suspended_until != null && match.suspended_until > now;

    const selRows = q.selections.all(matchId);
    const selsByMarket = new Map();
    for (const s of selRows) {
      if (!selsByMarket.has(s.market_id)) selsByMarket.set(s.market_id, []);
      selsByMarket.get(s.market_id).push(s);
    }

    const changes = [];
    const statuses = [];
    for (const mk of q.markets.all(matchId)) {
      if (mk.status === 'settled' || mk.status === 'void') continue;
      const pm = byMarket.get(`${mk.type}:${mk.line ?? ''}`);
      if (!pm) continue;
      const decided = mk.decided === 1 || (match.status === 'live' && isDecided(pm));
      const suspended = decided || mk.admin_suspended === 1 || goalWindow || match.status === 'finished';
      const status = suspended ? 'suspended' : 'open';
      if (status !== mk.status || (decided ? 1 : 0) !== mk.decided) {
        q.updateMarket.run(status, decided ? 1 : 0, mk.id);
        statuses.push({ marketId: mk.id, status, main: isMain(mk.type, mk.line) });
      }

      const margin = marginOf(margins, mk.type);
      for (const s of selsByMarket.get(mk.id) ?? []) {
        const p = pm.selections[s.key]?.p ?? 0;
        const priced = priceSelection(p, margin);
        const manualOk = s.manual_odds == null || keepsHouseEdge(p, s.manual_odds);
        const available = priced.available && manualOk ? 1 : 0;
        const effBefore = s.manual_odds ?? s.odds;
        const effAfter = s.manual_odds ?? priced.odds;
        const changed = priced.odds !== s.odds || available !== s.available;
        if (changed || Math.abs(p - s.probability) > 1e-7) {
          q.updateSelection.run(p, priced.odds, available, now, s.id);
        }
        if (effAfter !== effBefore) {
          q.history.run(s.id, effAfter, now);
          q.pruneHistory.run({ sel: s.id, keep: ODDS_HISTORY_KEEP });
        }
        if (effAfter !== effBefore || available !== s.available) {
          changes.push({ s: s.id, m: mk.id, o: effAfter, p: effBefore, a: available === 1, main: isMain(mk.type, mk.line) });
        }
      }
    }

    if (changes.length || statuses.length) {
      tx.afterCommit(() => {
        if (changes.length) bus.emit('odds', { matchId, changes });
        if (statuses.length) bus.emit('market:status', { matchId, statuses });
      });
    }
    return { changes, statuses };
  }

  /**
   * Pre-match random walk: each λ moves ±1–3 %, pulled back towards the rating-based value
   * and kept within ±25 % of it, then the match is repriced (inside tx).
   */
  function walk(matchId, rand = secureRandom) {
    const match = q.match.get(matchId);
    if (!match || match.status !== 'scheduled') return null;
    const teams = q.teams.all(match.home_team_id, match.away_team_id);
    const home = teams.find((t) => t.id === match.home_team_id);
    const away = teams.find((t) => t.id === match.away_team_id);
    const base = lambdasFromRatings(home, away);
    const step = (lambda, b) => {
      const pct = 0.01 + 0.02 * rand();
      let next = lambda * (1 + (rand() < 0.5 ? -pct : pct));
      next = b + (next - b) * 0.9; // mean reversion
      next = Math.min(b * 1.25, Math.max(b * 0.75, next));
      return clampLambda(next);
    };
    q.setLambdas.run(step(match.lambda_home, base.lambdaHome), step(match.lambda_away, base.lambdaAway), matchId);
    return reprice(matchId);
  }

  return { createMarkets, reprice, walk, marketCatalogue };
}
