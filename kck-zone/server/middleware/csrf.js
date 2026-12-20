// Synchronizer-token CSRF protection. The token lives in the session; clients send it in X-CSRF-Token.
import crypto from 'node:crypto';
import { forbidden } from '../lib/errors.js';

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

export function ensureCsrfToken(req) {
  if (!req.session.csrf) req.session.csrf = crypto.randomBytes(32).toString('base64url');
  return req.session.csrf;
}

function sameToken(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

export function csrfProtection(req, _res, next) {
  if (SAFE.has(req.method)) return next();
  if (!sameToken(req.get('x-csrf-token'), req.session?.csrf)) {
    return next(forbidden('CSRF_INVALID', 'Invalid or missing CSRF token'));
  }
  next();
}
