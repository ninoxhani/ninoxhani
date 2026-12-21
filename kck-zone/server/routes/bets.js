import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { requireUser } from '../middleware/auth.js';

export const idempotencyKey = z.string().min(8).max(64).regex(/^[A-Za-z0-9_-]+$/);

const placeBody = z.strictObject({
  type: z.enum(['single', 'multiple']),
  stake: z.number().int().positive().max(1_000_000_000),
  selections: z
    .array(z.strictObject({ selectionId: z.number().int().positive(), odds: z.number().int().min(101).max(50000) }))
    .min(1)
    .max(20),
  acceptOddsChanges: z.boolean().default(false),
  idempotencyKey,
});

export function betRoutes(ctx, limiters) {
  const r = Router();
  r.post('/', requireUser, limiters.action, validate({ body: placeBody }), (req, res) => {
    const result = ctx.betting.placeBet(req.user.id, req.valid.body);
    res.status(result.replay ? 200 : 201).json(result);
  });
  return r;
}
