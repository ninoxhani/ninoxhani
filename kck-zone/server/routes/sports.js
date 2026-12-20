import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { notFound } from '../lib/errors.js';

const idParam = z.strictObject({ id: z.coerce.number().int().positive() });

export function sportsRoutes(ctx) {
  const r = Router();

  r.get('/leagues', (_req, res) => res.json({ leagues: ctx.sports.leagues() }));

  r.get(
    '/matches',
    validate({
      query: z.strictObject({
        status: z.enum(['live', 'upcoming', 'finished']).default('upcoming'),
        league: z.string().max(60).optional(),
        limit: z.coerce.number().int().min(1).max(200).default(100),
      }),
    }),
    (req, res) => res.json({ matches: ctx.provider.getMatches(req.valid.query), serverTime: ctx.clock.now() }),
  );

  r.get('/matches/:id', validate({ params: idParam }), (req, res) => {
    const match = ctx.provider.getOdds(req.valid.params.id);
    if (!match) throw notFound('MATCH_NOT_FOUND', 'Match not found');
    res.json({ match, serverTime: ctx.clock.now() });
  });

  r.get('/results', validate({ query: z.strictObject({ limit: z.coerce.number().int().min(1).max(100).default(30) }) }), (req, res) =>
    res.json({ matches: ctx.sports.listMatches({ status: 'finished', limit: req.valid.query.limit }) }),
  );

  r.get('/selections/:id/history', validate({ params: idParam }), (req, res) =>
    res.json({ history: ctx.sports.selectionHistory(req.valid.params.id) }),
  );

  return r;
}
