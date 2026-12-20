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

/**
 * @param {{ config: ReturnType<typeof import('./config.js').loadConfig>,
 *           clock?: { now(): number }, db?: import('better-sqlite3').Database }} opts
 */
export function createContext({ config, clock = systemClock, db }) {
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
    close() {
      sessionStore.close();
      bus.removeAllListeners();
      if (db.open) db.close();
    },
  };
}
