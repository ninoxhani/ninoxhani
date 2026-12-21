import path from 'node:path';
import express from 'express';
import session from 'express-session';
import { ROOT_DIR } from './config.js';
import { securityHeaders } from './middleware/security.js';
import { loadUser } from './middleware/auth.js';
import { csrfProtection } from './middleware/csrf.js';
import { createRateLimiters } from './middleware/rate-limits.js';
import { apiNotFound, errorHandler } from './middleware/error-handler.js';
import { authRoutes } from './routes/auth.js';
import { meRoutes } from './routes/me.js';
import { adminRoutes } from './routes/admin/index.js';
import { sportsRoutes } from './routes/sports.js';
import { betRoutes } from './routes/bets.js';
import { gameRoutes, fairRoutes } from './routes/games.js';

const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const FONT_DIR = path.join(ROOT_DIR, 'node_modules', '@fontsource-variable', 'inter', 'files');

/**
 * Express app without listen(); supertest drives it directly.
 * @param {ReturnType<typeof import('./context.js').createContext>} ctx
 * @param {{ rateLimits?: object, log?: Console }} [opts]
 */
export function createApp(ctx, { rateLimits, log = console } = {}) {
  const { config } = ctx;
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);

  const sessionMiddleware = session({
    name: 'kck.sid',
    secret: config.sessionSecret,
    store: ctx.sessionStore,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: 'strict',
      secure: config.cookieSecure,
      maxAge: config.sessionMaxAgeMs,
    },
  });
  const limiters = createRateLimiters(config, rateLimits);

  app.use(securityHeaders(config));
  app.use(express.json({ limit: '32kb' }));
  app.use(sessionMiddleware);
  app.use(loadUser(ctx));

  const api = express.Router();
  api.use(csrfProtection);
  api.get('/health', (_req, res) => res.json({ ok: true, time: ctx.clock.now() }));
  api.use('/auth', authRoutes(ctx, limiters));
  api.use('/me', meRoutes(ctx));
  api.use('/sports', sportsRoutes(ctx));
  api.use('/bets', betRoutes(ctx, limiters));
  api.use('/games', gameRoutes(ctx, limiters));
  api.use('/fair', fairRoutes(ctx, limiters));
  api.use('/admin', adminRoutes(ctx, limiters));
  api.use(apiNotFound);
  app.use('/api', api);

  app.use('/fonts', express.static(FONT_DIR, { maxAge: config.isProd ? '30d' : 0, fallthrough: false }));
  app.use(express.static(PUBLIC_DIR, { index: false, maxAge: config.isProd ? '1h' : 0 }));
  // SPA shells: admin under /admin, client everywhere else (History-API routing on the client).
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const isAdmin = req.path === '/admin' || req.path.startsWith('/admin/');
    res.sendFile(path.join(PUBLIC_DIR, isAdmin ? 'admin/index.html' : 'index.html'));
  });

  app.use(errorHandler(log));
  return { app, sessionMiddleware };
}
