import { forbidden, unauthorized } from '../lib/errors.js';

/**
 * Loads req.user from the session on every request. A session is dropped when the user no longer
 * exists, is blocked, or its session_version changed (password change/reset, block).
 */
export function loadUser(ctx) {
  return (req, _res, next) => {
    req.user = null;
    const s = req.session;
    if (s?.userId) {
      const u = ctx.users.getById(s.userId);
      if (u && u.status === 'active' && u.sessionVersion === s.sv) {
        req.user = u;
      } else {
        delete s.userId;
        delete s.sv;
        delete s.role;
      }
    }
    next();
  };
}

export function requireUser(req, _res, next) {
  if (!req.user) return next(unauthorized());
  next();
}

export function requireAdmin(req, _res, next) {
  if (!req.user) return next(unauthorized());
  if (req.user.role !== 'admin') return next(forbidden('ADMIN_ONLY', 'Admin only'));
  next();
}

/** Promisified session helpers (express-session is callback based). */
export const regenerateSession = (req) =>
  new Promise((resolve, reject) => req.session.regenerate((err) => (err ? reject(err) : resolve())));

export const saveSession = (req) =>
  new Promise((resolve, reject) => req.session.save((err) => (err ? reject(err) : resolve())));

/** Start a fresh session for a logged-in user (new session id: prevents session fixation). */
export async function startUserSession(req, user) {
  await regenerateSession(req);
  req.session.userId = user.id;
  req.session.role = user.role;
  req.session.sv = user.sessionVersion;
  await saveSession(req);
}
