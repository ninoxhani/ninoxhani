import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from '../helpers.js';
import { migrate } from '../../server/db/migrate.js';
import { createSettingsService } from '../../server/services/settings.js';

describe('settings', () => {
  let env;
  before(() => {
    env = setup();
  });
  after(() => env.close());

  test('defaults from the spec', () => {
    const s = env.ctx.settings.getAll();
    assert.equal(s.starting_balance, 500);
    assert.equal(s.min_stake, 50);
    assert.equal(s.max_stake, 50_000);
    assert.equal(s.max_payout, 1_000_000);
    assert.equal(s.max_selections, 10);
    assert.deepEqual(s.margins, {
      '1X2': 0.05, DC: 0.05, DNB: 0.05, OU: 0.06, BTTS: 0.06, CS: 0.15, AH: 0.05, HT1X2: 0.07, HTFT: 0.12, TT: 0.07,
    });
    assert.equal(s.games.dice.edge, 0.01);
    assert.equal(s.games.mines.edge, 0.01);
    assert.equal(s.games.crash.edge, 0.03);
    assert.equal(s.games.roulette.edge, undefined, 'roulette edge is structural, not configurable');
    assert.equal(s.match_real_minutes, 10);
  });

  test('update validates every key and rejects unknown keys / invalid combos', () => {
    const { tx, settings } = env.ctx;
    const code = (fn) => {
      try {
        fn();
      } catch (e) {
        return e.code;
      }
      return 'NO_ERROR';
    };
    assert.equal(code(() => tx(() => settings.update({ nope: 1 }, null))), 'VALIDATION_ERROR');
    assert.equal(code(() => tx(() => settings.update({ min_stake: 50.5 }, null))), 'VALIDATION_ERROR');
    assert.equal(code(() => tx(() => settings.update({ min_stake: 60_000 }, null))), 'VALIDATION_ERROR');
    assert.equal(code(() => tx(() => settings.update({ margins: { '1X2': 0.05 } }, null))), 'VALIDATION_ERROR');
    assert.equal(code(() => tx(() => settings.update({ games: { ...settings.get('games'), crash: { enabled: true, edge: 0.5 } } }, null))), 'VALIDATION_ERROR');
    assert.equal(settings.get('min_stake'), 50, 'nothing changed');

    const r = tx(() => settings.update({ starting_balance: 1000, min_stake: 20 }, null));
    assert.deepEqual(r.before, { starting_balance: 500, min_stake: 50 });
    assert.deepEqual(r.after, { starting_balance: 1000, min_stake: 20 });
    assert.equal(settings.get('starting_balance'), 1000);
  });

  test('a rolled back update leaves the old value (no stale cache)', () => {
    const { tx, settings } = env.ctx;
    assert.throws(() =>
      tx(() => {
        settings.update({ max_selections: 5 }, null);
        assert.equal(settings.get('max_selections'), 5);
        throw new Error('rollback');
      }),
    );
    assert.equal(settings.get('max_selections'), 10);
  });

  test('ensureDefaults never overwrites stored values; values persist for a new service instance', () => {
    const { db, tx, clock } = env.ctx;
    const fresh = createSettingsService({ db, tx, clock });
    fresh.ensureDefaults();
    assert.equal(fresh.get('starting_balance'), 1000);
  });

  test('migrations are idempotent', () => {
    assert.deepEqual(migrate(env.ctx.db), []);
  });
});

describe('config', () => {
  test('dev session secret is generated once and reused (logins survive a restart)', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const { loadConfig } = await import('../../server/config.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kck-secret-'));
    try {
      const opts = { __skipDotenv: true, NODE_ENV: 'development', DB_PATH: path.join(dir, 'kck.db'), SESSION_SECRET: '' };
      const a = loadConfig(opts).sessionSecret;
      const b = loadConfig(opts).sessionSecret;
      assert.equal(a, b);
      assert.equal(a.length, 64);
      assert.throws(() => loadConfig({ ...opts, NODE_ENV: 'production' }), /SESSION_SECRET/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
