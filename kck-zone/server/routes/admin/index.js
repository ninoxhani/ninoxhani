import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../../middleware/validate.js';
import { requireAdmin, startUserSession, saveSession } from '../../middleware/auth.js';
import { ensureCsrfToken } from '../../middleware/csrf.js';
import { unauthorized, notFound } from '../../lib/errors.js';
import { ledgerQuery } from '../me.js';

const idParam = z.strictObject({ id: z.coerce.number().int().positive() });
const reasonSchema = z.string().trim().min(3).max(200);

/**
 * Admin API. `/login` is the only route reachable without the admin role; everything mounted
 * after `requireAdmin` is protected. Sub-routers are exported so a test can walk every route.
 */
export function adminRoutes(ctx, limiters) {
  const r = Router();

  r.post(
    '/login',
    limiters.auth,
    validate({ body: z.strictObject({ username: z.string().max(50), password: z.string().max(200) }) }),
    async (req, res) => {
      const user = await ctx.users.authenticate(req.valid.body.username, req.valid.body.password);
      // A valid client account gets the same generic error as a wrong password.
      if (user.role !== 'admin') throw unauthorized('INVALID_CREDENTIALS', 'Invalid username or password');
      await startUserSession(req, user);
      const csrfToken = ensureCsrfToken(req);
      await saveSession(req);
      res.json({ user: ctx.users.publicUser(user), csrfToken });
    },
  );

  r.use(requireAdmin, limiters.admin);
  for (const { mount, router } of adminSubRouters(ctx)) r.use(mount, router);
  return r;
}

export function adminSubRouters(ctx) {
  return [
    { mount: '/users', router: usersRouter(ctx) },
    { mount: '/settings', router: settingsRouter(ctx) },
    { mount: '/audit', router: auditRouter(ctx) },
    { mount: '/matches', router: matchesRouter(ctx) },
    { mount: '/markets', router: marketsRouter(ctx) },
    { mount: '/selections', router: selectionsRouter(ctx) },
    { mount: '/teams', router: teamsRouter(ctx) },
    { mount: '/bets', router: betsRouter(ctx) },
    { mount: '/dashboard', router: dashboardRouter(ctx) },
  ];
}

function usersRouter(ctx) {
  const r = Router();

  r.get(
    '/',
    validate({
      query: z.strictObject({
        q: z.string().trim().max(50).optional(),
        status: z.enum(['active', 'blocked']).optional(),
        role: z.enum(['client', 'admin']).optional(),
        page: z.coerce.number().int().min(1).default(1),
        pageSize: z.coerce.number().int().min(1).max(100).default(50),
      }),
    }),
    (req, res) => res.json(ctx.users.search(req.valid.query)),
  );

  r.get('/:id', validate({ params: idParam }), (req, res) => {
    res.json({ user: ctx.users.detail(req.valid.params.id) });
  });

  r.get(
    '/:id/rounds',
    validate({ params: idParam, query: z.strictObject({ game: z.enum(['dice', 'roulette', 'mines', 'crash']).optional() }) }),
    (req, res) => {
      ctx.users.detail(req.valid.params.id);
      const game = req.valid.query.game;
      const rows = ctx.db
        .prepare(`SELECT * FROM game_rounds WHERE user_id = ? ${game ? 'AND game = ?' : ''} ORDER BY id DESC LIMIT 50`)
        .all(...[req.valid.params.id, ...(game ? [game] : [])]);
      res.json({ items: rows.map((r) => ctx.games.publicRound(r)) });
    },
  );

  r.get('/:id/ledger', validate({ params: idParam, query: ledgerQuery }), (req, res) => {
    ctx.users.detail(req.valid.params.id); // 404 if missing
    res.json(ctx.ledger.list(req.valid.params.id, req.valid.query));
  });

  r.post('/:id/block', validate({ params: idParam, body: z.strictObject({ reason: reasonSchema }) }), (req, res) => {
    const u = ctx.users.setStatus(req.user.id, req.valid.params.id, 'blocked', req.valid.body.reason, req.ip);
    res.json({ user: u && ctx.users.publicUser(u) });
  });

  r.post('/:id/unblock', validate({ params: idParam, body: z.strictObject({ reason: reasonSchema }) }), (req, res) => {
    const u = ctx.users.setStatus(req.user.id, req.valid.params.id, 'active', req.valid.body.reason, req.ip);
    res.json({ user: u && ctx.users.publicUser(u) });
  });

  r.post(
    '/:id/reset-password',
    validate({ params: idParam, body: z.strictObject({ newPassword: z.string().max(200) }) }),
    async (req, res) => {
      const u = await ctx.users.adminResetPassword(req.user.id, req.valid.params.id, req.valid.body.newPassword, req.ip);
      res.json({ user: ctx.users.publicUser(u) });
    },
  );

  r.post(
    '/:id/balance',
    validate({
      params: idParam,
      body: z.strictObject({
        direction: z.enum(['credit', 'debit']),
        amount: z.number().int().min(1).max(10_000_000),
        reason: reasonSchema,
        confirm: z.literal(true),
      }),
    }),
    (req, res) => {
      const { direction, amount, reason } = req.valid.body;
      const result = ctx.users.adjustBalance(req.user.id, req.valid.params.id, { direction, amount, reason }, req.ip);
      res.json(result);
    },
  );

  return r;
}

function settingsRouter(ctx) {
  const r = Router();
  r.get('/', (_req, res) => res.json({ settings: ctx.settings.getAll() }));
  // Body shape is validated per key inside settings.update (unknown keys -> 400).
  r.put('/', (req, res) => {
    const result = ctx.tx(() => {
      const changes = ctx.settings.update(req.body, req.user.id);
      ctx.audit.log({
        adminId: req.user.id,
        action: 'settings.update',
        targetType: 'settings',
        payload: changes,
        ip: req.ip,
      });
      return changes;
    });
    res.json({ settings: ctx.settings.getAll(), changed: Object.keys(result.after) });
  });
  return r;
}

function auditRouter(ctx) {
  const r = Router();
  r.get(
    '/',
    validate({
      query: z.strictObject({
        adminId: z.coerce.number().int().positive().optional(),
        action: z.string().max(50).optional(),
        targetType: z.string().max(30).optional(),
        targetId: z.coerce.number().int().positive().optional(),
        from: z.coerce.number().int().optional(),
        to: z.coerce.number().int().optional(),
        page: z.coerce.number().int().min(1).default(1),
        pageSize: z.coerce.number().int().min(1).max(100).default(50),
      }),
    }),
    (req, res) => res.json(ctx.audit.list(req.valid.query)),
  );
  return r;
}


const goals = z.number().int().min(0).max(30);

function matchesRouter(ctx) {
  const r = Router();
  r.get(
    '/',
    validate({
      query: z.strictObject({
        status: z.enum(['scheduled', 'live', 'finished', 'void']).optional(),
        league: z.string().max(60).optional(),
        from: z.coerce.number().int().optional(),
        to: z.coerce.number().int().optional(),
        page: z.coerce.number().int().min(1).default(1),
        pageSize: z.coerce.number().int().min(1).max(100).default(50),
      }),
    }),
    (req, res) => res.json(ctx.matchAdmin.listMatches(req.valid.query)),
  );
  r.post(
    '/',
    validate({
      body: z.strictObject({
        homeTeamId: z.number().int().positive(),
        awayTeamId: z.number().int().positive(),
        kickoffAt: z.number().int().positive(),
      }),
    }),
    (req, res) => {
      const id = ctx.matchAdmin.createManualMatch(req.valid.body, req.user.id, req.ip);
      res.status(201).json({ match: ctx.sports.getMatch(id) });
    },
  );
  r.get('/:id', validate({ params: idParam }), (req, res) => {
    const match = ctx.sports.getMatch(req.valid.params.id);
    if (!match) throw notFoundError();
    res.json({ match, liability: ctx.matchAdmin.liability(req.valid.params.id) });
  });
  r.post(
    '/:id/result',
    validate({ params: idParam, body: z.strictObject({ home: goals, away: goals, htHome: goals, htAway: goals }) }),
    (req, res) => {
      const result = ctx.matchAdmin.setResult(req.valid.params.id, req.valid.body, req.user.id, req.ip);
      res.json({ match: ctx.sports.getMatch(req.valid.params.id), ...result });
    },
  );
  r.post('/:id/void', validate({ params: idParam, body: z.strictObject({ reason: reasonSchema }) }), (req, res) => {
    const result = ctx.matchAdmin.voidMatch(req.valid.params.id, req.valid.body.reason, req.user.id, req.ip);
    res.json({ match: ctx.sports.getMatch(req.valid.params.id), ...result });
  });
  r.post('/:id/suspend', validate({ params: idParam }), (req, res) => {
    ctx.matchAdmin.setMatchSuspended(req.valid.params.id, true, req.user.id, req.ip);
    res.json({ match: ctx.sports.getMatch(req.valid.params.id) });
  });
  r.post('/:id/reopen', validate({ params: idParam }), (req, res) => {
    ctx.matchAdmin.setMatchSuspended(req.valid.params.id, false, req.user.id, req.ip);
    res.json({ match: ctx.sports.getMatch(req.valid.params.id) });
  });
  return r;
}

function marketsRouter(ctx) {
  const r = Router();
  r.post('/:id/suspend', validate({ params: idParam }), (req, res) =>
    res.json({ market: ctx.matchAdmin.setMarketSuspended(req.valid.params.id, true, req.user.id, req.ip) }),
  );
  r.post('/:id/reopen', validate({ params: idParam }), (req, res) =>
    res.json({ market: ctx.matchAdmin.setMarketSuspended(req.valid.params.id, false, req.user.id, req.ip) }),
  );
  return r;
}

function selectionsRouter(ctx) {
  const r = Router();
  r.put(
    '/:id/odds',
    validate({ params: idParam, body: z.strictObject({ odds: z.number().int().min(101).max(50000) }) }),
    (req, res) => res.json({ selection: ctx.matchAdmin.setManualOdds(req.valid.params.id, req.valid.body.odds, req.user.id, req.ip) }),
  );
  r.delete('/:id/odds', validate({ params: idParam }), (req, res) =>
    res.json({ selection: ctx.matchAdmin.setManualOdds(req.valid.params.id, null, req.user.id, req.ip) }),
  );
  return r;
}

function teamsRouter(ctx) {
  const r = Router();
  r.get('/', (_req, res) =>
    res.json({
      teams: ctx.db
        .prepare('SELECT id, name, short_name AS short, league_name AS league, rating_attack AS attack, rating_defense AS defense FROM teams ORDER BY league_name, name')
        .all(),
    }),
  );
  return r;
}

function betsRouter(ctx) {
  const r = Router();
  r.get(
    '/',
    validate({
      query: z.strictObject({
        status: z.enum(['open', 'settled', 'won', 'lost', 'void']).optional(),
        userId: z.coerce.number().int().positive().optional(),
        matchId: z.coerce.number().int().positive().optional(),
        before: z.coerce.number().int().positive().optional(),
        limit: z.coerce.number().int().min(1).max(100).default(50),
      }),
    }),
    (req, res) => res.json(ctx.betting.listBets(req.valid.query)),
  );
  return r;
}

const notFoundError = () => notFound('MATCH_NOT_FOUND', 'Match not found');

function dashboardRouter(ctx) {
  const r = Router();
  r.get('/', validate({ query: z.strictObject({ range: z.enum(['today', '7d']).default('today') }) }), (req, res) =>
    res.json(ctx.dashboard.summary(req.valid.query.range)),
  );
  return r;
}
