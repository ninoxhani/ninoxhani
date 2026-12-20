# KÇK Zone — STATUS

DEMO — virtual money only / DEMO — vetëm para virtuale.

**Current phase:** 0 — Plan. **Waiting for approval** of `docs/PLAN.md` §11 before Phase 1 starts.
**Last updated:** 2026-12-20

## Implemented
- Phase 0 documents: `docs/PLAN.md` (stack, folder tree, engine/settlement/games design, security, test plan, open decisions), `docs/schema.sql` (full DDL), `docs/API.md` (HTTP routes + Socket.IO events).

## Tested
- `docs/schema.sql` loads without errors in SQLite 3.53.1 (Python `sqlite3`, in-memory). Checked by hand: duplicate `bet_win` for one bet rejected by the unique index; `UPDATE` on `ledger` rejected by the trigger; negative balance rejected by the CHECK; duplicate line-less market rejected; two O/U markets with different lines accepted.
- No application code exists yet, so nothing else is tested.

## Partial
- None.

## Missing (by phase)
- Phase 1 — Core: DB + migrations, auth, roles, ledger service, settings, seed, admin balance API + tests.
- Phase 2 — Odds engine, match simulator, scheduler, sockets + tests.
- Phase 3 — Betting + settlement + tests.
- Phase 4 — Client UI.
- Phase 5 — Admin UI.
- Phase 6 — Games (Dice, Roulette, Mines, KÇK Rocket), provably fair, /fair + tests.
- Phase 7 — Hardening, README, pm2, optional extra game.

## Out of scope for v1 (future)
- Cash-out on sports bets.
- Paying bets on markets decided before full time (they settle at FT in v1).
- Real-data odds provider (interface prepared; needs a licensed feed).

## Known issues / open decisions
- See `docs/PLAN.md` §11: project location, re-settlement rule when a user already spent winnings, roulette edge, crash restart policy, schema additions, odds rounding direction.
- Native modules (`better-sqlite3`, `bcrypt`) must install from prebuilt binaries on Windows; not yet verified on your machine. Fallback for bcrypt: `bcryptjs`.

## Next step
- After approval: Phase 1.
