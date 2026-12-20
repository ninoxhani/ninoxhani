# KÇK Zone — Phase 0 plan

DEMO sports betting and casino, virtual ALL only. Companion files: [`schema.sql`](schema.sql) (DDL, validated against SQLite 3.53), [`API.md`](API.md) (HTTP routes + Socket.IO events), [`../STATUS.md`](../STATUS.md).

## 1. Stack (versions checked on npm, 2026-12-20)

| Package | Version | Why / note |
|---|---|---|
| Node.js | 22 LTS or 24 LTS | `better-sqlite3@13` and `helmet@9` both require Node ≥ 22 |
| express | ^5.3 | Express 5: async errors reach the error handler without wrappers |
| better-sqlite3 | ^13.2 | synchronous, prebuilt binaries for Windows x64 on Node 22/24 |
| socket.io | ^4.8 | `io.engine.use(session)` shares the Express session (supported since 4.6) |
| express-session | ^1.19 | with a **custom ~50-line Store on better-sqlite3** (same DB file). The npm `better-sqlite3-session-store` is at 0.1.0; not worth a dependency |
| zod | ^4 | |
| bcrypt | ^6 | cost 12. Native, ships prebuilds. If install fails on a Windows box, `bcryptjs@3` is a drop-in fallback (same hash format) |
| helmet | ^9 | strict CSP: `default-src 'self'`, no inline scripts/styles, `connect-src 'self'` (+ ws same origin) |
| express-rate-limit | ^8 | |
| dotenv | latest | |
| @fontsource-variable/inter | latest | Inter served from our own origin (no Google Fonts → CSP stays `'self'`, no third-party requests) |
| dev: supertest ^7, pm2 ^7 | | tests use `node:test` |

**CSRF:** no package (`csurf` is deprecated). Synchronizer token kept in the session, sent as `X-CSRF-Token`, compared with `crypto.timingSafeEqual`. Together with `SameSite=Strict` this covers state-changing routes. Socket connections check `Origin`.

**Single process.** The match scheduler, odds engine and crash loop are in-process singletons, and SQLite has one writer. `ecosystem.config.cjs` therefore runs **one instance in fork mode** (never cluster). Behind nginx with HTTPS on the VPS; `trust proxy` = 1 and `Secure` cookies in production.

## 2. Folder tree

The repository root is the GitHub profile repo (its `README.md` shows on the profile), so the project lives in **`kck-zone/`**. It can be moved to its own repository later with no code change.

```
kck-zone/
├─ package.json            scripts: start, dev, seed, reset-db, test, check:ledger
├─ .env.example  .gitignore  ecosystem.config.cjs  README.md  STATUS.md
├─ docs/                   PLAN.md, schema.sql, API.md
├─ data/                   kck.db (gitignored)
├─ server/
│  ├─ index.js             entry: config → db → migrate → app → http + io → engines start
│  ├─ app.js               createApp({ db, config, clock }) — no listen(), used by supertest
│  ├─ config.js            dotenv + zod validation of env
│  ├─ db/
│  │  ├─ connection.js     open + pragmas (WAL, foreign_keys, busy_timeout)
│  │  ├─ migrate.js        applies migrations/NNN_*.sql in order, records schema_migrations
│  │  ├─ migrations/001_init.sql
│  │  └─ session-store.js
│  ├─ lib/                 money.js (odds/payout math, BigInt multiples), clock.js (injectable now()),
│  │                       errors.js (AppError + codes), ids.js
│  ├─ middleware/          auth.js (requireUser/requireAdmin + session_version check), csrf.js,
│  │                       rate-limits.js, validate.js (zod), security.js (helmet/CSP), error-handler.js
│  ├─ routes/              auth.js, me.js, sports.js, bets.js, fair.js, games.js,
│  │                       admin/{index,users,matches,settings,audit,dashboard}.js
│  ├─ sockets/             index.js (auth, rooms, client events), emit.js (helpers used by services)
│  └─ services/
│     ├─ ledger.js         the ONLY code that changes users.balance
│     ├─ settings.js  users.js  audit.js
│     ├─ odds/             poisson.js, markets.js (score matrix → all markets), pricing.js (margin, clamp, rounding),
│     │                    engine.js (random walk, in-play repricing, suspension), provider.js (OddsProvider
│     │                    interface + factory from ODDS_PROVIDER env), simulated-provider.js
│     ├─ fixtures.js       fictional leagues/teams, fixture generation
│     ├─ match-sim.js      minute ticks, goals, HT/FT, restart catch-up
│     ├─ scheduler.js      keeps ≥12 upcoming, drives kickoff / ticks / odds walk
│     ├─ betting.js        placement
│     ├─ settlement.js     per-market resolvers + bet settlement + re-settlement
│     └─ games/            fair.js (seeds, HMAC, floats), dice.js, roulette.js, mines.js,
│                          crash-chain.js, crash.js (round loop)
├─ public/
│  ├─ index.html           client shell (DEMO banner, header, bottom nav)
│  ├─ css/                 tokens.css (colours/spacing), base.css, components.css, games.css
│  ├─ js/                  app.js, router.js, api.js (fetch + CSRF + idempotency keys), socket.js, i18n.js,
│  │                       store.js, format.js, views/ (sports, match, betslip, mybets, transactions,
│  │                       casino, dice, roulette, mines, crash, profile, fair, auth), fair/verify.js (Web Crypto)
│  ├─ i18n/sq.json  en.json
│  └─ admin/               index.html, css/admin.css, js/ (dashboard, users, matches, settings, audit)
├─ scripts/                seed.js, reset-db.js, check-ledger.js
└─ tests/                  helpers.js (temp DB per test file, fake clock), unit/*.test.js, api/*.test.js
```

npm test command: `node --test "tests/**/*.test.js"` (written with escaped double quotes in package.json; npm runs scripts through `cmd.exe` on Windows, where single quotes are not stripped).

## 3. Core rules in code

- **Ledger service** `ledger.apply(tx, { userId, amount, type, refType, refId, reason, createdBy })`: reads balance, rejects if `balance + amount < 0`, updates `users.balance`, inserts the ledger row with `balance_after`. Callers always run inside `db.transaction(fn).immediate()` (= `BEGIN IMMEDIATE`). Socket `balance` events are emitted **after** commit only.
- DB guards back the code guards: `balance >= 0` CHECK, ledger append-only triggers, and a partial UNIQUE index so the same bet/round can never get a second stake, win or refund row. A settlement bug therefore fails loudly instead of paying twice.
- `scripts/check-ledger.js`: for every user `balance == SUM(ledger.amount)` and each row's `balance_after` equals the running sum; exits 1 on any mismatch.
- Clock is injected (`clock.now()`), so match timing, lockouts and crash cash-out timing are testable without sleeping.

## 4. Odds engine

- Team ratings → `λ_home = BASE × att_home × def_away × HOME_ADV`, `λ_away = BASE × att_away × def_home` (BASE ≈ 1.35, HOME_ADV ≈ 1.10; tuned in Phase 2 so typical λ sits in 0.6–2.4).
- Score matrix `P(i,j)` for 0..10 goals from independent Poisson; the tail beyond 10 is folded into the 10 row/column so the matrix sums to exactly 1.
- Halves: first half uses 0.45·λ, second half 0.55·λ. Poisson is additive, so the full-time matrix equals the convolution of the two halves; HT 1X2 and HT/FT come from the half matrices and stay consistent with the FT markets.
- Markets from the matrix: 1X2, DC, DNB (draw → void; fair p = p1/(1−pX)), O/U 0.5–4.5, BTTS, CS 0-0…4-4 + other, AH ±0.5/±1.5/±2.5 (half lines, no push), HT 1X2, HT/FT (9), team totals O/U 0.5 & 1.5.
- Pricing: `odds = 1 / (p × (1 + margin_type))`, clamp to 1.01–500.00, **round down** to hundredths. Rounding down keeps the house margin at or above target. Selections whose clamp distorts the book (p ≈ 0 or ≈ 1) are reported by a test, not hidden.
- Pre-match: every 30 s each λ moves by a random ±1–3 %, the match is repriced, and only selections whose integer odds changed are written (+ `odds_history`, pruned to the last 50) and broadcast.
- In-play: final score = current score + Poisson(remaining λ). Remaining λ at minute t: first half `0.45λ·(45−t)/45 + 0.55λ`; second half `0.55λ·(90−t)/45`. Matrix is shifted by the current score. Markets already decided (e.g. Over 1.5 once 2 goals are in, HT markets after half-time) close early and are settled at FT (settled immediately when the outcome can no longer change — see §6).
- Goal → all markets of the match `suspended` for `goal_suspend_s` (10 s), then reopened with new odds. Admin-suspended markets (`admin_suspended=1`) are never reopened by the engine. `manual_odds` are never touched by the engine.
- `OddsProvider` interface `{ getMatches(), getOdds(matchId), start(), stop() }`. `SimulatedProvider` is the default; `ODDS_PROVIDER` in `.env` selects another implementation later (licensed feed). No scraping.

## 5. Match lifecycle and restart safety

- Scheduler (tick every 1 s): if fewer than `min_upcoming` (12) scheduled matches, create fixtures from 4 fictional leagues (Liga Orion, Liga Meteor, Liga Neon, Liga Vertigo — placeholder names, ~10 fictional teams each), kickoffs staggered 5–15 min apart, a team never in two overlapping matches.
- Kickoff → `live`. A match minute lasts `real_minutes × 60 / 90` s (6.67 s at the default 10). `real_minutes` is frozen into the match row at creation, so changing the speed setting only affects new matches.
- Each minute is one transaction: `UPDATE matches SET minute = m … WHERE id = ? AND minute = m − 1`. If 0 rows change, the minute was already processed and nothing happens. Goals for that minute are sampled with the in-play λ and inserted as `match_events` in the same transaction. This is what makes restarts free of duplicate goals.
- On restart the scheduler computes the target minute from `kickoff_at` and the wall clock, and catches up missed minutes in a tight loop (each still one guarded transaction). A match whose end time passed while the server was down is finished and settled on startup.
- Minute 45 → HT score stored. Minute 90 → `finished` → settlement in the same flow.

## 6. Betting and settlement

- Placement: see API.md (`POST /api/bets`). Odds compared as integers; with `acceptOddsChanges` the bet is placed at the **current** odds and the response says so.
- Settlement of a match (one transaction): resolve every selection from the final score (`won/lost/void`), mark markets `settled`, then for each open bet touching the match: singles pay `floor(stake × odds / 100)`; multiples settle only when all legs are resolved — any lost leg → lost; void legs count as 1.00 and the total is recomputed with the same BigInt rule; all legs void → full refund. Bet updates use `WHERE status = 'open'`, and the ledger UNIQUE index blocks a second payout, so running settlement twice is a no-op (tested).
- Early decided markets: a selection whose result can no longer change can be resolved during play, but bets are paid only at FT (simpler and still correct). Possible later improvement.
- Void match: all selections void → singles refunded (`bet_refund`), legs count 1.00 in multiples.
- Cash-out: out of scope for v1.

## 7. Admin result override (re-settlement) — **needs your decision**

When an admin changes the result of a match that is already settled, bets that flip must be corrected. Proposal:
- New ledger type `bet_resettle` (signed amount, `reference_id` = bet). Won → lost: `−payout`; lost → won: `+payout`; with a void change, the difference.
- **Problem:** a user may have already spent the winnings, and the balance can never go below 0. Proposed rule: the debit is capped at the current balance, the uncollected remainder is written to `audit_log` (and shown to the admin before confirming). Alternative: refuse the override if any affected user cannot cover the debit.

## 8. Casino (provably fair)

- Per user: `user_seeds` row (32 random bytes, SHA-256 hash shown before play, editable client seed, nonce +1 per round). Rotation reveals the old seed; rounds keep `user_seed_id`, so `/fair` can verify them after the reveal. Rotation and client-seed change are blocked while a Mines round is active.
- Floats: 4 bytes per float from `HMAC_SHA256(server_seed, client_seed:nonce:cursor)`.
- **Dice:** roll = `floor(f × 10000) / 100` (0.00–99.99). Win chance = target (under) or 99.99 − target (over), allowed 2–98 %. Multiplier `(1 − edge) × 100 / chance`, floored to ten-thousandths. RTP test over 100k rolls.
- **Roulette:** `floor(f × 37)`. Every bet type validated against a fixed table of legal number groups; standard payouts (35, 17, 11, 8, 5, 2, 1:1). European edge is structurally 2.70 %; **proposal: roulette edge is shown read-only, admin can only enable/disable it** (changing payouts would no longer be standard roulette).
- **Mines:** positions = first `mines` entries of a Fisher–Yates shuffle of 0..24 driven by the floats; stored in `state_json`, never sent until the round ends. Multiplier after k picks `(1 − edge) × Π_{i<k} (25 − i)/(25 − mines − i)`. Cash out after ≥1 pick.
- **KÇK Rocket (crash):** chain of 100 000 hashes generated by `seed.js` (`h[i−1] = sha256(h[i])`); rounds use it from the top down and the commitment (sha256 of the first hash to be played) is published on `/fair`. Per round: `u` = first 52 bits of `HMAC_SHA256(hash, public_salt)` / 2^52; `crash = max(1.00, floor(100 × (1 − edge) / (1 − u)) / 100)`. Phases: 6 s betting → running with `m(t) = e^(0.00006·t)` → crashed → next round. Crash time `t_c = ln(crash)/0.00006` ms is known to the server. A cash-out received at server time `t < t_c` pays `floor(stake × m(t))` (m floored to hundredths, never above crash); auto cash-out at target T pays exactly T if `T ≤ crash`. Up to 2 bets per round. **Restart during a running round:** the round is marked `aborted` and its open bets refunded (`game_refund`). Tests use the fake clock for timing and check RTP ≈ 0.97 for fixed targets.
- Optional Phase 7: Plinko or Keno.

## 9. Security checklist

bcrypt 12 · session id regenerated on login · `httpOnly` + `SameSite=Strict` (+ `Secure` in prod) · CSRF token on all mutations · helmet strict CSP, no inline JS (all event handlers in modules) · rate limits: login/register 10 / 15 min / IP, bets & game actions 60 / min / user, crash cash-out per socket · lockout: 5 failures → 15 min (`locked_until`) · zod `.strict()` on every body/query · prepared statements only · generic login errors · `session_version` kills sessions on block / password change · sockets join `user:<id>` / `admins` from the session only · `.env` and `data/` gitignored · admin routes covered by a 403 test that iterates the router's route list.

## 10. Tests (node:test + supertest)

Per phase, all must pass before the phase is marked done.
- P1: auth flows, lockout, CSRF rejection, admin 403 on every admin route, ledger invariants, concurrent debits cannot overdraw, check-ledger script.
- P2: per-market probabilities sum to 1 (±1e-9), implied sum ≈ 1 + margin (within rounding/clamp), cross-market consistency (DC = sums of 1X2, AH −0.5 = home win, HT/FT marginals = HT and FT 1X2), in-play shift, restart catch-up produces no duplicate goals.
- P3: settlement for every market type incl. AH, HT, HT/FT, CS "other", DNB push, void match, multiples with void legs, idempotent placement and settlement, odds-changed path, re-settlement.
- P6: fixed-seed determinism vectors (shared with the browser verifier), dice/mines formulas, roulette payout table, crash cash-out timing with fake clock, 100k-round RTP within tolerance.

## 11. Decisions for you to approve

1. Project in `kck-zone/` inside this repo (profile README untouched).
2. Custom session store and custom CSRF (no extra packages).
3. Single pm2 instance in fork mode.
4. Re-settlement rule in §7: cap at balance + audit (default) or refuse the override.
5. Roulette edge read-only (2.70 %), enable/disable only.
6. Crash restart policy: abort running round and refund.
7. Schema additions beyond your list: `sessions`, `schema_migrations`, `match_events`, `user_seeds` (replaces `users.client_seed`), `crash_chain`, `crash_rounds`; columns `users.locked_until`, `users.session_version`, `matches.real_minutes/source/suspended_until/result_overridden/settled_at`, `markets.admin_suspended`, `bets.payout`; ledger types `bet_resettle`, `game_refund`; idempotency keys unique **per user**.
8. Odds rounded **down** to hundredths after margin.
9. Inter self-hosted via `@fontsource-variable/inter`.
10. Fictional league names: Liga Orion, Liga Meteor, Liga Neon, Liga Vertigo (change if you prefer).

Note for a public VPS deployment: even with virtual money, keep the DEMO banner and the "no monetary value" text in the footer and on registration, and consider an 18+ notice and invite-only registration if strangers can reach it.
