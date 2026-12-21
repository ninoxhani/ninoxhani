// Environment configuration, validated with zod. Paths resolve from the project root,
// so `npm start` works no matter which folder PowerShell is in.
import path from 'node:path';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const boolish = z
  .union([z.boolean(), z.string()])
  .transform((v) => v === true || v === 'true' || v === '1');

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DB_PATH: z.string().default('./data/kck.db'),
  SESSION_SECRET: z.string().optional(),
  SESSION_MAX_AGE_HOURS: z.coerce.number().int().min(1).max(24 * 30).default(24),
  TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(0),
  COOKIE_SECURE: boolish.optional(),
  BCRYPT_COST: z.coerce.number().int().min(4).max(15).default(12),
  ADMIN_USERNAME: z.string().optional(),
  ADMIN_PASSWORD: z.string().optional(),
  MATCH_REAL_MINUTES: z.coerce.number().int().min(1).max(120).default(10),
  ODDS_PROVIDER: z.string().default('simulated'),
  RATE_LIMIT_DISABLED: boolish.default(false),
});

/**
 * Build the runtime config. `overrides` is used by tests (no .env needed there).
 * @param {Record<string, unknown>} [overrides]
 */
export function loadConfig(overrides = {}) {
  if (!overrides.__skipDotenv) dotenv.config({ path: path.join(ROOT_DIR, '.env'), quiet: true });
  const { __skipDotenv, ...rest } = overrides;
  const env = EnvSchema.parse({ ...process.env, ...rest });

  const isProd = env.NODE_ENV === 'production';
  const dbPath = env.DB_PATH === ':memory:' ? ':memory:' : path.resolve(ROOT_DIR, env.DB_PATH);
  let sessionSecret = env.SESSION_SECRET;
  if (!sessionSecret || sessionSecret.length < 32) {
    if (isProd) throw new Error('SESSION_SECRET must be set (at least 32 characters) in production.');
    sessionSecret = devSessionSecret(dbPath);
  }
  if (isProd && env.BCRYPT_COST < 12) throw new Error('BCRYPT_COST must be >= 12 in production.');

  return {
    env: env.NODE_ENV,
    isProd,
    isTest: env.NODE_ENV === 'test',
    host: env.HOST,
    port: env.PORT,
    dbPath,
    sessionSecret,
    sessionMaxAgeMs: env.SESSION_MAX_AGE_HOURS * 3600_000,
    trustProxy: env.TRUST_PROXY,
    cookieSecure: env.COOKIE_SECURE ?? isProd,
    bcryptCost: env.BCRYPT_COST,
    adminUsername: env.ADMIN_USERNAME,
    adminPassword: env.ADMIN_PASSWORD,
    matchRealMinutes: env.MATCH_REAL_MINUTES,
    oddsProvider: env.ODDS_PROVIDER,
    rateLimitDisabled: env.RATE_LIMIT_DISABLED,
  };
}

/**
 * Development only: when SESSION_SECRET is not set, generate one once and keep it next to the database
 * (data/.session-secret, gitignored with data/), so logins survive a restart. In-memory DBs (tests) get a
 * random secret per process.
 */
function devSessionSecret(dbPath) {
  if (dbPath === ':memory:') return crypto.randomBytes(32).toString('hex');
  const file = path.join(path.dirname(dbPath), '.session-secret');
  try {
    const existing = fs.readFileSync(file, 'utf8').trim();
    if (existing.length >= 32) return existing;
  } catch {
    /* create below */
  }
  const secret = crypto.randomBytes(32).toString('hex');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, secret, { mode: 0o600 });
  return secret;
}
