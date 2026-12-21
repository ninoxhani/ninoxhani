// Builds the object graph shared by the HTTP app, sockets, scripts and tests.
import { EventEmitter } from 'node:events';
import { openDb, createTx } from './db/connection.js';
import { migrate } from './db/migrate.js';
import { SqliteSessionStore } from './db/session-store.js';
import { systemClock } from './lib/clock.js';
import { createLedgerService } from './services/ledger.js';
import { createSettingsService } from './services/settings.js';
import { createAuditService } from './services/audit.js';
import { createUserService } from './services/users.js';
import { ensureTeams } from './services/sports/teams.js';
import { createOddsEngine } from './services/sports/engine.js';
import { createSportsQueries } from './services/sports/queries.js';
import { createOddsProvider } from './services/sports/provider.js';
import { secureRandom } from './lib/rng.js';
import { createBettingService } from './services/betting.js';
import { createSettlementService } from './services/settlement.js';
import { createMatchAdmin } from './services/match-admin.js';
import { createFairService } from './services/games/fair.js';
import { createInstantGames } from './services/games/instant.js';
import { createCrashGame } from './services/games/crash.js';
import { createDashboard } from './services/dashboard.js';

/**
 * @param {{ config: ReturnType<typeof import('./config.js').loadConfig>,
 *           clock?: { now(): number }, db?: import('better-sqlite3').Database,
 *           rand?: () => number, log?: Console, crashChainLength?: number }} opts
 */
export function createContext({ config, clock = systemClock, db, rand = secureRandom, log = console, crashChainLength }) {
  db ??= openDb(config.dbPath);
  migrate(db, { now: clock.now });

  const bus = new EventEmitter();
  bus.setMaxListeners(50);
  const tx = createTx(db);
  const settings = createSettingsService({
    db,
    tx,
    clock,
    bus,
    defaults: { match_real_minutes: config.matchRealMinutes },
  });
  settings.ensureDefaults();
  const audit = createAuditService({ db, clock });
  const ledger = createLedgerService({ db, tx, clock, bus });
  // express-session computes cookie expiry from the real clock, so the store does too.
  const sessionStore = new SqliteSessionStore(db, { ttlMs: config.sessionMaxAgeMs });
  const users = createUserService({ db, tx, clock, config, settings, ledger, audit, bus, sessionStore });

  ensureTeams(db);
  const engine = createOddsEngine({ db, tx, clock, settings, bus });
  const sports = createSportsQueries({ db, clock });
  const provider = createOddsProvider(config.oddsProvider, {
    db, tx, clock, settings, bus, engine, rand, log, queries: sports,
  });
  const betting = createBettingService({ db, tx, clock, settings, ledger, bus });
  const settlement = createSettlementService({ db, tx, clock, ledger, bus, log });
  // Settlement runs inside the same transaction that finishes the match (minute 90).
  provider.scheduler.onFinished((matchId) => settlement.settleMatch(matchId));
  const matchAdmin = createMatchAdmin({
    db, tx, clock, audit, engine, scheduler: provider.scheduler, settlement, bus,
  });
  const fair = createFairService({ db, tx, clock });
  const games = createInstantGames({ db, tx, clock, settings, ledger, fair, bus });
  const crash = createCrashGame({ db, tx, clock, settings, ledger, bus, log, chainLength: crashChainLength ?? (config.isTest ? 500 : 100_000) });

  return {
    config,
    clock,
    db,
    bus,
    tx,
    settings,
    audit,
    ledger,
    users,
    sessionStore,
    engine,
    sports,
    provider,
    scheduler: provider.scheduler,
    betting,
    settlement,
    matchAdmin,
    fair,
    games,
    crash,
    dashboard: createDashboard({ db, clock }),
    close() {
      provider.stop();
      crash.stop();
      sessionStore.close();
      bus.removeAllListeners();
      if (db.open) db.close();
    },
  };
}
