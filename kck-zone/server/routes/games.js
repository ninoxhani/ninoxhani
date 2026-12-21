import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { requireUser } from '../middleware/auth.js';
import { idempotencyKey } from './bets.js';

const GAME = z.enum(['dice', 'roulette', 'mines', 'crash']);
const stake = z.number().int().positive().max(1_000_000_000);
const rouletteBet = z.strictObject({
  kind: z.enum(['straight', 'split', 'street', 'corner', 'line', 'dozen', 'column', 'red', 'black', 'odd', 'even', 'low', 'high']),
  numbers: z.array(z.number().int().min(0).max(36)).max(6).optional(),
  value: z.number().int().min(1).max(3).optional(),
  amount: z.number().int().min(1).max(1_000_000_000),
});

export function gameRoutes(ctx, limiters) {
  const r = Router();
  const user = [requireUser, limiters.action];

  r.get('/', (_req, res) => {
    const s = ctx.settings.getAll();
    res.json({ games: s.games, minStake: s.min_stake, maxStake: s.max_stake, maxPayout: s.max_payout, rouletteEdge: 1 / 37 });
  });

  r.get('/:game/recent', validate({ params: z.strictObject({ game: GAME }) }), (req, res) => {
    const g = req.valid.params.game;
    res.json({ items: g === 'crash' ? ctx.crash.state().history : ctx.games.recent(g) });
  });
  r.get('/:game/mine', requireUser, validate({ params: z.strictObject({ game: GAME }) }), (req, res) =>
    res.json({ items: ctx.games.myRounds(req.user.id, req.valid.params.game) }),
  );

  r.post(
    '/dice/roll',
    ...user,
    validate({
      body: z.strictObject({ stake, target: z.number().int().min(1).max(9998), direction: z.enum(['over', 'under']), idempotencyKey }),
    }),
    (req, res) => res.json({ round: ctx.games.dice(req.user.id, req.valid.body) }),
  );

  r.post(
    '/roulette/spin',
    ...user,
    validate({ body: z.strictObject({ bets: z.array(rouletteBet).min(1).max(40), idempotencyKey }) }),
    (req, res) => res.json({ round: ctx.games.roulette(req.user.id, req.valid.body) }),
  );

  r.get('/mines/active', requireUser, (req, res) => res.json({ round: ctx.games.minesActive(req.user.id) }));
  r.post(
    '/mines/start',
    ...user,
    validate({ body: z.strictObject({ stake, mines: z.number().int().min(1).max(24), idempotencyKey }) }),
    (req, res) => res.json({ round: ctx.games.minesStart(req.user.id, req.valid.body) }),
  );
  r.post(
    '/mines/reveal',
    ...user,
    validate({ body: z.strictObject({ roundId: z.number().int().positive(), cell: z.number().int().min(0).max(24) }) }),
    (req, res) => res.json({ round: ctx.games.minesReveal(req.user.id, req.valid.body) }),
  );
  r.post(
    '/mines/cashout',
    ...user,
    validate({ body: z.strictObject({ roundId: z.number().int().positive() }) }),
    (req, res) => res.json({ round: ctx.games.minesCashout(req.user.id, req.valid.body) }),
  );

  r.get('/crash/state', (req, res) => res.json(ctx.crash.state(req.user?.id ?? null)));
  r.post(
    '/crash/bet',
    ...user,
    validate({
      body: z.strictObject({
        slot: z.union([z.literal(1), z.literal(2)]),
        amount: stake,
        autoCashout: z.number().int().min(101).max(1_000_000).nullable().optional(),
        idempotencyKey,
      }),
    }),
    (req, res) => res.json({ bet: ctx.crash.placeBet(req.user.id, req.valid.body) }),
  );
  r.post('/crash/cashout', ...user, validate({ body: z.strictObject({ slot: z.union([z.literal(1), z.literal(2)]) }) }), (req, res) =>
    res.json({ cashout: ctx.crash.cashout(req.user.id, req.valid.body) }),
  );

  return r;
}

export function fairRoutes(ctx, limiters) {
  const r = Router();
  r.get('/seed', requireUser, (req, res) => res.json(ctx.fair.publicSeed(req.user.id)));
  r.put('/client-seed', requireUser, limiters.action, validate({ body: z.strictObject({ clientSeed: z.string().min(1).max(64) }) }), (req, res) =>
    res.json(ctx.fair.rotate(req.user.id, req.valid.body.clientSeed)),
  );
  r.post('/rotate', requireUser, limiters.action, (req, res) => res.json(ctx.fair.rotate(req.user.id)));
  r.get('/rounds/:id', requireUser, validate({ params: z.strictObject({ id: z.coerce.number().int().positive() }) }), (req, res) =>
    res.json({ round: ctx.games.getRound(req.user.id, req.valid.params.id) }),
  );
  r.get('/crash', (_req, res) => res.json(ctx.crash.fairInfo()));
  r.get('/crash/:id', validate({ params: z.strictObject({ id: z.coerce.number().int().positive() }) }), (req, res) =>
    res.json({ round: ctx.crash.fairRound(req.valid.params.id) }),
  );
  return r;
}
