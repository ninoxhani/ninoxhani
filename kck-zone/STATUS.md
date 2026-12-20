# KÇK Zone — STATUS

DEMO — virtual money only / DEMO — vetëm para virtuale.

**Current phase:** 1 — Core: **done**. Next: Phase 2 (odds engine, match simulator, scheduler, sockets).
**Last updated:** 2026-12-20

Phase 0 decisions approved by the owner: project in `kck-zone/`; custom session store + CSRF; single pm2
instance; re-settlement debit capped at balance + audit; roulette edge fixed 2.70 % (on/off only);
crash round aborted + refunded on restart; odds rounded down; fictional leagues Orion / Meteor / Neon / Vertigo.
Owner's emphasis: live matches/games must update in real time, and the odds part needs extra care.

## Implemented
- **Database:** `server/db/connection.js` (WAL, foreign keys, busy timeout), transaction runner `createTx` with
  BEGIN IMMEDIATE and after-commit hooks (socket events only after a commit), migration runner +
  `migrations/001_init.sql` (full schema from Phase 0).
- **Sessions:** custom express-session store on the same SQLite file (`sessions` table, expiry cleanup,
  "destroy all sessions of a user").
- **Ledger service:** the only code that changes `users.balance`; one ledger row + balance update per change;
  sign rules per type; refuses to run outside a transaction; balance can never go below 0 (code + DB CHECK);
  double stake/win/refund blocked by a unique index; ledger and audit log are append-only (DB triggers).
- **Settings service:** every key with its own zod schema and default (spec values); cross-checks
  (min ≤ max stake ≤ max payout); in-memory cache that is never filled from an uncommitted transaction.
- **Users / auth:** register (500 ALL `signup_bonus` in the same transaction), login, logout, change password,
  language. bcrypt (cost 12; 4 in tests), passwords 8–72 bytes, usernames 3–20 `[A-Za-z0-9_.]`, case-insensitive
  unique. Generic login errors (including a dummy bcrypt compare for unknown users), lockout 5 failures → 15 min,
  session id regenerated on login, `session_version` invalidates sessions on password change/reset and block.
- **Security middleware:** helmet with strict CSP (`'self'` only, no inline), synchronizer CSRF token on every
  state-changing API call, rate limits (auth per IP; action/admin per user), zod `.strict()` validation,
  JSON error format with stable codes, 32 kB body limit.
- **Admin API:** separate admin login; `requireAdmin` on every route after `/login`; users search/detail/ledger,
  block/unblock, reset password, **balance credit/debit** (required reason, `confirm: true`, ledger
  `admin_credit/admin_debit` + `created_by`, audit row, live balance event), settings read/update with audit,
  audit log with filters.
- **Socket.IO:** shares the Express session; same-origin check; users auto-join only `user:<id>`, admins `admins`;
  whitelisted public rooms (`sports`, `crash`, `match:<id>`); `balance`, `session:revoked` (+ disconnect),
  `admin:activity`, `time` sync.
- **Scripts:** `seed.js` (idempotent; first admin from `.env`), `reset-db.js` (needs `--yes`, extra `--force` in
  production), `check-ledger.js` (balance == SUM(ledger) and running `balance_after` per row; exit 1 on mismatch).
- `.env.example`, `ecosystem.config.cjs` (pm2, one fork instance), README with PowerShell commands, placeholder
  client/admin pages with the DEMO banner.

## Tested
- `npm test`: **46 tests, 46 pass, 0 fail** (Linux, Node 22.23.5):
  - ledger: signup bonus, outside-transaction refusal, balance_after, overdraft refusal with no side effects,
    debit to exactly 0, sign/type/amount validation, double payout blocked + rolled back, append-only triggers,
    events only after commit, check-ledger detects tampering;
  - **real concurrency:** 4 worker threads with separate connections on one DB file, 240 debits of 10 against
    1000 ALL → exactly 100 succeed, balance 0, ledger consistent;
  - settings: defaults, validation, rollback leaves no stale cache, ensureDefaults never overwrites, migrations idempotent;
  - auth API: CSP/headers, register + cookie flags, unique username, validation, no self-promotion to admin, CSRF
    (missing / wrong / other session's token), malformed JSON, generic errors, session regeneration, lockout with
    a fake clock, logout, password change kills other sessions, profile, ledger pagination, 404 + SPA fallback,
    rate limit → 429;
  - admin API: **every admin route returns 401 anonymous and 403 for a client** (routes discovered from the
    routers), client account refused at admin login, credit 1000 → balance/ledger/audit, input validation,
    debit below 0 → 422 with nothing written, 20 parallel debits → exactly 5 succeed, block/unblock, reset password,
    search with escaped wildcards, settings + audit;
  - sockets: admin credit reaches only that user's socket live with the right balance; block → `session:revoked` +
    disconnect; anonymous sockets join no user room; private rooms cannot be joined by name; foreign Origin refused.
- **Manual end-to-end** against the running server (`npm run seed` twice, `npm start`, curl): register → 500 ALL,
  admin login, credit 1000 → 1500, client gets 403 on admin API, DEMO banner served, Socket.IO client served,
  `npm run check:ledger` OK, graceful shutdown, `reset-db` guard and deletion.
- **Not tested yet:** install/run on Windows 11 (all runs so far on Linux). The code avoids POSIX-only paths and the
  npm test glob is quoted for cmd.exe, but please run `npm install`, `npm test`, `npm run seed`, `npm start` once on
  your machine.

## Partial
- Rate limiter `action` (bets/games) exists but has no routes yet (Phase 3/6).
- Admin dashboard API (`/api/admin/dashboard`) not built yet — planned with the admin UI (Phase 5), when there are
  bets and games to report on.

## Missing (by phase)
- Phase 2 — Odds engine (Poisson matrix, all 10 market types, margins, random walk, in-play), match simulator,
  scheduler (≥12 upcoming), restart catch-up, fictional teams in seed, sports API, odds/score socket events + tests.
- Phase 3 — Betting (singles/multiples, odds-change handling, idempotency) + settlement (all markets, voids,
  re-settlement) + tests.
- Phase 4 — Client UI. Phase 5 — Admin UI + dashboard API.
- Phase 6 — Games (Dice, Roulette, Mines, KÇK Rocket), provably fair, `/fair` + tests.
- Phase 7 — Hardening, full test run, optional extra game.

## Out of scope for v1 (future)
- Cash-out on sports bets. Paying bets on markets decided before full time. Real-data odds provider
  (interface prepared in Phase 2; needs a licensed feed).

## Known issues / notes
- Deviation from the spec: pm2 file is `ecosystem.config.cjs` (the project uses ES modules, so a `.js` config
  would not load in pm2).
- In development, if `SESSION_SECRET` is empty a random one is generated per start, so logins do not survive a
  restart. Set it in `.env` to keep sessions. In production it is required (startup fails without it).
- Admin ledger rows use `reference_type='admin'`, `reference_id=<admin id>`; the audit row holds the ledger id.

## Next step
- Phase 2: odds engine first, with the probability/consistency tests written before the scheduler and sockets.
