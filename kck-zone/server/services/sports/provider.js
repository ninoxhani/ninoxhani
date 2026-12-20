// OddsProvider: where fixtures, live scores and prices come from.
//
// interface OddsProvider {
//   name: string
//   start(): void            // begin producing fixtures / updates
//   stop(): void
//   getMatches(filter)       // public match list (see queries.listMatches)
//   getOdds(matchId)         // one match with all markets (see queries.getMatch)
// }
//
// `SimulatedProvider` (default) generates fictional fixtures, simulates them and prices them with the
// in-house Poisson engine. A licensed real-data provider can be added later as another factory here and
// selected with ODDS_PROVIDER in .env. Scraping bookmaker sites is explicitly out of scope.
import { createScheduler } from './scheduler.js';

export function createSimulatedProvider(deps) {
  const scheduler = createScheduler(deps);
  return {
    name: 'simulated',
    scheduler,
    start: (intervalMs) => scheduler.start(intervalMs),
    stop: () => scheduler.stop(),
    getMatches: (filter) => deps.queries.listMatches(filter),
    getOdds: (matchId) => deps.queries.getMatch(matchId),
  };
}

const FACTORIES = { simulated: createSimulatedProvider };

export function createOddsProvider(name, deps) {
  const factory = FACTORIES[name];
  if (!factory) throw new Error(`Unknown ODDS_PROVIDER "${name}". Available: ${Object.keys(FACTORIES).join(', ')}`);
  return factory(deps);
}
