import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import { AppError } from '../lib/errors.js';

const DEFAULTS = {
  auth: { windowMs: 15 * 60_000, limit: 10 }, // login / register per IP
  action: { windowMs: 60_000, limit: 120 }, // bets / game actions per user (a Mines round can need 25 clicks)
  admin: { windowMs: 60_000, limit: 300 },
};

/**
 * @param {{ rateLimitDisabled: boolean }} config
 * @param {Partial<typeof DEFAULTS>} [overrides] tests use small limits here
 */
export function createRateLimiters(config, overrides = {}) {
  const make = (name, keyByUser) => {
    const opts = { ...DEFAULTS[name], ...overrides[name] };
    if (config.rateLimitDisabled) return (_req, _res, next) => next();
    return rateLimit({
      windowMs: opts.windowMs,
      limit: opts.limit,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      keyGenerator: keyByUser
        ? (req) => (req.user ? `u:${req.user.id}` : `ip:${ipKeyGenerator(req.ip ?? '')}`)
        : (req) => ipKeyGenerator(req.ip ?? ''),
      handler: (_req, _res, next) => next(new AppError('RATE_LIMITED', 429, 'Too many requests, try again later')),
    });
  };
  return { auth: make('auth', false), action: make('action', true), admin: make('admin', true) };
}
