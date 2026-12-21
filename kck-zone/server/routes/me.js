import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { requireUser } from '../middleware/auth.js';
import { LEDGER_TYPES } from '../services/ledger.js';
import { langSchema } from '../services/users.js';
import { notFound } from '../lib/errors.js';

export const ledgerQuery = z.strictObject({
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  type: z.enum(LEDGER_TYPES).optional(),
});

export function meRoutes(ctx) {
  const r = Router();
  r.use(requireUser);

  r.get('/ledger', validate({ query: ledgerQuery }), (req, res) => {
    res.json(ctx.ledger.list(req.user.id, req.valid.query));
  });

  r.get(
    '/bets',
    validate({
      query: z.strictObject({
        status: z.enum(['open', 'settled', 'won', 'lost', 'void']).optional(),
        before: z.coerce.number().int().positive().optional(),
        limit: z.coerce.number().int().min(1).max(100).default(30),
      }),
    }),
    (req, res) => res.json(ctx.betting.listBets({ userId: req.user.id, ...req.valid.query })),
  );

  r.get('/bets/:id', validate({ params: z.strictObject({ id: z.coerce.number().int().positive() }) }), (req, res) => {
    const bet = ctx.betting.getBet(req.user.id, req.valid.params.id);
    if (!bet) throw notFound('BET_NOT_FOUND', 'Bet not found');
    res.json({ bet });
  });

  r.patch('/profile', validate({ body: z.strictObject({ lang: langSchema }) }), (req, res) => {
    res.json({ user: ctx.users.publicUser(ctx.users.setLang(req.user.id, req.valid.body.lang)) });
  });

  return r;
}
