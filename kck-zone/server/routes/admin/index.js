import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../../middleware/validate.js';
import { requireAdmin, startUserSession, saveSession } from '../../middleware/auth.js';
import { ensureCsrfToken } from '../../middleware/csrf.js';
import { unauthorized } from '../../lib/errors.js';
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

