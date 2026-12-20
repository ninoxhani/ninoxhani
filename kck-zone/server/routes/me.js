import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { requireUser } from '../middleware/auth.js';
import { LEDGER_TYPES } from '../services/ledger.js';
import { langSchema } from '../services/users.js';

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

  r.patch('/profile', validate({ body: z.strictObject({ lang: langSchema }) }), (req, res) => {
    res.json({ user: ctx.users.publicUser(ctx.users.setLang(req.user.id, req.valid.body.lang)) });
  });

  return r;
}
