// Admin-editable settings. Each key has its own zod schema and default; values stored as JSON.
import { z } from 'zod';
import { badRequest } from '../lib/errors.js';

const money = (max, min = 0) => z.number().int().min(min).max(max);
const margin = z.number().min(0).max(0.5);
const edge = z.number().min(0).max(0.1);

export const MARGIN_TYPES = ['1X2', 'DC', 'DNB', 'OU', 'BTTS', 'CS', 'AH', 'HT1X2', 'HTFT', 'TT'];

export const SETTINGS_SCHEMA = {
  starting_balance: { schema: money(10_000_000), default: 500 },
  min_stake: { schema: money(1_000_000, 1), default: 50 },
  max_stake: { schema: money(100_000_000, 1), default: 50_000 },
  max_payout: { schema: money(1_000_000_000, 1), default: 1_000_000 },
  max_selections: { schema: z.number().int().min(2).max(20), default: 10 },
  margins: {
    schema: z.strictObject(Object.fromEntries(MARGIN_TYPES.map((k) => [k, margin]))),
    default: {
      '1X2': 0.05,
      DC: 0.05,
      DNB: 0.05,
      OU: 0.06,
      BTTS: 0.06,
      CS: 0.15,
      AH: 0.05,
      HT1X2: 0.07,
      HTFT: 0.12,
      TT: 0.07,
    },
  },
  games: {
    schema: z.strictObject({
      dice: z.strictObject({ enabled: z.boolean(), edge }),
      // European roulette edge is structural (2.70%): enable/disable only.
      roulette: z.strictObject({ enabled: z.boolean() }),
      mines: z.strictObject({ enabled: z.boolean(), edge }),
      crash: z.strictObject({ enabled: z.boolean(), edge }),
    }),
    default: {
      dice: { enabled: true, edge: 0.01 },
      roulette: { enabled: true },
      mines: { enabled: true, edge: 0.01 },
      crash: { enabled: true, edge: 0.03 },
    },
  },
  match_real_minutes: { schema: z.number().int().min(1).max(120), default: 10 },
  goal_suspend_seconds: { schema: z.number().int().min(0).max(120), default: 10 },
  min_upcoming_matches: { schema: z.number().int().min(1).max(50), default: 12 },
  odds_walk_seconds: { schema: z.number().int().min(5).max(600), default: 30 },
  lockout: {
    schema: z.strictObject({
      max_failed: z.number().int().min(3).max(20),
      minutes: z.number().int().min(1).max(1440),
    }),
    default: { max_failed: 5, minutes: 15 },
  },
};

export const SETTING_KEYS = Object.keys(SETTINGS_SCHEMA);

/**
 * @param {{ db: import('better-sqlite3').Database, tx: Function & { afterCommit: Function },
 *           clock: { now(): number }, bus?: import('node:events').EventEmitter,
 *           defaults?: Record<string, unknown> }} deps
 */
export function createSettingsService({ db, tx, clock, bus, defaults = {} }) {
  const q = {
    all: db.prepare('SELECT key, value FROM settings'),
    insertIfMissing: db.prepare(
      'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO NOTHING',
    ),
    upsert: db.prepare(
      `INSERT INTO settings (key, value, updated_at, updated_by) VALUES (@key, @value, @now, @by)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at,
                                      updated_by = excluded.updated_by`,
    ),
  };
  /** @type {Record<string, any> | null} */
  let cache = null;

  const defaultFor = (key) => (key in defaults ? defaults[key] : SETTINGS_SCHEMA[key].default);

  /** Insert defaults for keys that are missing (existing values are never overwritten). */
  function ensureDefaults() {
    tx(() => {
      for (const key of SETTING_KEYS) {
        const value = SETTINGS_SCHEMA[key].schema.parse(defaultFor(key));
        q.insertIfMissing.run(key, JSON.stringify(value), clock.now());
      }
    });
    cache = null;
  }

  function load() {
    const out = {};
    for (const key of SETTING_KEYS) out[key] = structuredClone(defaultFor(key));
    for (const row of q.all.all()) {
      if (!(row.key in SETTINGS_SCHEMA)) continue;
      const parsed = SETTINGS_SCHEMA[row.key].schema.safeParse(JSON.parse(row.value));
      if (parsed.success) out[row.key] = parsed.data;
      else console.error(`[settings] stored value for ${row.key} is invalid; using default`);
    }
    return out;
  }

  // Never fill the cache from inside a transaction: it might still roll back.
  function snapshot() {
    if (cache) return cache;
    const fresh = load();
    if (!db.inTransaction) cache = fresh;
    return fresh;
  }

  function getAll() {
    return structuredClone(snapshot());
  }

  function get(key) {
    if (!(key in SETTINGS_SCHEMA)) throw new Error(`unknown setting: ${key}`);
    return structuredClone(snapshot()[key]);
  }

  /**
   * Validate and store a partial update. Throws 400 on unknown keys or invalid values.
   * Must be called inside tx() (so callers can write the audit row in the same transaction).
   * @param {Record<string, unknown>} patch
   * @param {number|null} adminId
   * @returns {{ before: Record<string, unknown>, after: Record<string, unknown> }}
   */
  function update(patch, adminId) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw badRequest('VALIDATION_ERROR', 'Settings patch must be an object');
    }
    const keys = Object.keys(patch);
    if (keys.length === 0) throw badRequest('VALIDATION_ERROR', 'Nothing to update');
    const current = getAll();
    const before = {};
    const after = {};
    const issues = [];
    for (const key of keys) {
      if (!(key in SETTINGS_SCHEMA)) {
        issues.push({ path: [key], message: 'Unknown setting' });
        continue;
      }
      const parsed = SETTINGS_SCHEMA[key].schema.safeParse(patch[key]);
      if (!parsed.success) {
        for (const i of parsed.error.issues) issues.push({ path: [key, ...i.path], message: i.message });
        continue;
      }
      before[key] = current[key];
      after[key] = parsed.data;
    }
    const merged = { ...current, ...after };
    if (merged.min_stake > merged.max_stake) issues.push({ path: ['min_stake'], message: 'min_stake > max_stake' });
    if (merged.max_stake > merged.max_payout) issues.push({ path: ['max_stake'], message: 'max_stake > max_payout' });
    if (issues.length) throw badRequest('VALIDATION_ERROR', 'Invalid settings', { issues });

    for (const [key, value] of Object.entries(after)) {
      q.upsert.run({ key, value: JSON.stringify(value), now: clock.now(), by: adminId });
    }
    cache = null;
    tx.afterCommit(() => bus?.emit('settings', { keys: Object.keys(after) }));
    return { before, after };
  }

  return { ensureDefaults, get, getAll, update };
}
