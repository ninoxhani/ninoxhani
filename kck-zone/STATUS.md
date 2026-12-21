# KÇK Zone — STATUS

DEMO — virtual money only / DEMO — vetëm para virtuale.

**Current phase:** 7 — Hardening & final verification: **done. All phases 0–7 complete.**
**Last updated:** 2026-12-21

Phase 0 decisions approved by the owner: project in `kck-zone/`; custom session store + CSRF; single pm2
instance; re-settlement debit capped at balance + audit; roulette edge fixed 2.70 % (on/off only);
crash round aborted + refunded on restart; odds rounded down; fictional leagues Orion / Meteor / Neon / Vertigo.
Owner's emphasis: live matches/games must update in real time, and the odds part needs extra care.

## Definition of done — verified
| Requirement | Evidence |
|---|---|
| Fresh clone: `npm install && npm run seed && npm start` works | Done on a fresh `git clone` of the branch (Linux): install, seed, start; `npm test` 159/159 in the clone |
| Register → 500 ALL, 50 ALL bet, settles automatically, balance + ledger correct | Browser run on the fresh clone (1-minute matches): 500 → 450, bet settled at full time (lost 0-1), ledger `signup_bonus +500, bet_stake −50`, `check:ledger` OK |
| Admin credits 1000 ALL with reason; user sees it live; ledger + audit | Browser: player tab 500 → 1 500 ALL without reload; ledger `admin_credit` with `created_by`; audit `balance.credit` |
| Odds and live scores update without reload, continuously | Browser: minute 4' → 6' and 22 odds flashes in 15 s; scheduler keeps ≥ 12 fixtures |
| All four games work with provably-fair verification | Browser: Dice, Roulette, Mines, KÇK Rocket played; `/fair` re-computed dice and crash (✔); API tests re-compute every game after seed rotation |
| All tests pass; ledger integrity passes | `npm test` **159 / 159**; `npm run check:ledger` OK after every E2E run |
| Restart safety | Fresh-clone run: `kill -9` at 40' of a live match, restart → match caught up, 0 goal/event mismatches, 0 double full-time events, 0 double payouts |

## Implemented — Phase 7 (hardening)
- Rate limits added to KÇK Rocket REST cash-out and seed rotation; action limit 120/min per user.
- Development session secret generated once into `data/.session-secret` (logins survive restarts; production still
  requires `SESSION_SECRET`). Found by the E2E run, covered by a test.
- Security review: no inline styles/scripts (strict CSP holds), every `innerHTML` path uses escaped templates,
  admin routes 403 for clients (walked by a test), CSRF on all mutations, generic login errors, lockout.
- README rewritten: Windows PowerShell quick start, configuration, VPS + pm2 + nginx (WebSocket) + HTTPS,
  troubleshooting.

## Implemented — Phase 5 (admin panel, `public/admin/`)
- Separate admin login (`/admin`, `POST /api/admin/login`; client accounts get the generic error); every admin
  API route requires role=admin (walked by a test: 401 anonymous / 403 client).
- **Dashboard** (`GET /api/admin/dashboard?range=today|7d`, figures from the ledger): users total / active / new,
  open bets + exposure, stakes / payouts / virtual GGR / hold for sports and each game, admin credits/debits,
  live & upcoming matches, virtual ALL held by players; refresh every 15 s + live activity feed (big bets,
  big wins, balance adjustments over the `admins` socket room).
- **Users**: search + status filter + paging; detail with balance and ledger-consistency check; credit / debit with
  required reason and confirmation dialog (cannot go below 0; ledger + audit; the player's balance updates live);
  block / unblock with reason; reset password; tabs for ledger, bets and game rounds
  (`GET /api/admin/users/:id/rounds`).
- **Matches**: list by status, create manual match, match page with every market: engine/manual odds, manual
  override / clear, per-selection liability (singles count/stake/potential, multiples), suspend/reopen market or
  match, set / override result (re-settles; shortfalls reported), void.
- **Settings**: limits, match speed, margins per market type, enable/disable + edge per game, lockout.
- **Audit log**: filter by action / target type / id, paging.

## Implemented — Phase 6 (casino, provably fair)
- **Provably fair** (`server/services/games/fair.js`, shared verifier `public/js/fair/core.js`): per-user server
  seed (32 random bytes) shown as its SHA-256 before play, user-editable client seed, nonce per round;
  bytes = HMAC-SHA256(server seed, "client:nonce:cursor"), 4 bytes per float. Rotation (or a new client seed)
  reveals the old seed and fills it into its rounds. Seeds cannot change during an active Mines round.
- **Dice** (0.00–99.99, over/under, 2–98 %, multiplier (1 − edge)·100/chance, edge 1 %), **Roulette** (European,
  straight/split/street/corner/line incl. 0-groups, dozens, columns, even-money; every layout validated; several
  chips per spin; result decided before the animation), **Mines** (5×5, 1–24 mines, positions fixed at start and
  never sent before the round ends, multiplier (1 − edge)·Π(25−i)/(25−mines−i) in BigInt, cash out after 1+ pick).
- **KÇK Rocket** (original crash game): committed SHA-256 seed chain (100 000 rounds, commitment public), crash
  point from HMAC(round hash, commitment) with edge 3 % (stored per round so old rounds stay verifiable),
  6 s betting, m(t) = e^(0.00006·t), up to 2 bets per round, manual cash-out over Socket.IO or REST judged by the
  **server clock**, auto cash-out pays exactly its target, live player list, last 20 crash points, restart →
  unfinished round aborted and bets refunded (`game_refund`).
- Max payout applies to games (rejected up front for Dice/Roulette; capped at cash-out for Mines/Rocket).
- Admin settings: enable/disable each game, edges for Dice, Mines and Rocket (roulette edge fixed 2.70 %).
- **UI**: casino lobby, Dice (slider + over/under, live payout), Roulette (board, chips, inside-bet builder, undo,
  spin animation, recent numbers), Mines (board, resume after reload, cash out), KÇK Rocket (canvas flight,
  2 bet panels with auto cash-out, players, history), `/fair` (seeds, rotate, in-browser verification for all four
  games, crash chain check).

## Implemented — Phase 4 (client UI, `public/`)
- Plain HTML/CSS/ES modules, no build step, strict CSP (no inline JS/CSS; every interpolated value escaped by
  the `html` template helper). Inter self-hosted from `@fontsource-variable/inter` at `/fonts`.
- Bilingual Shqip/English (`public/i18n/*.json`, 186 keys, toggle in the header, default Albanian, saved to the
  profile). DEMO banner on every page, "no monetary value" footer.
- Header: text logo "KÇK Zone", live balance (socket, flashes green/red), language toggle, user menu.
  Bottom navigation on mobile (Sports, Live, Casino, My bets, Profile); top navigation on desktop.
- Sports: tabs All / Live / Upcoming, league filter, rows with 1X2 + O/U 2.5 + BTTS and "+N" to the match page,
  kickoff countdown, live minute/score; odds flash green/red on change, suspended markets show a lock; list
  refreshes on kickoff / full time / new fixtures.
- Match page: header with score, minute, HT score and goal list; all 22 markets grouped in collapsible sections.
- Bet slip: sidebar ≥1100 px, bottom drawer + floating button on mobile; single / multiple toggle; per-bet stakes
  for several singles; quick stakes 50/100/200/500; total odds and potential win computed with the server's integer
  rules; follows live odds of its selections (old price struck through); "accept any odds changes" option;
  ODDS_CHANGED → shows new prices with "Accept and place"; clear translated errors; persisted in localStorage.
- My bets (open / settled, live refresh), Transactions (own ledger, load more), Profile (language, password,
  logout), Login / Register, Casino lobby (games arrive in Phase 6). Toasts for bet settlement and connection loss.
- Accessibility: skip link, focus moved to the page heading on navigation, visible focus, aria-labels on odds
  buttons (match, market, selection, price), aria-pressed for slip state, reduced-motion support.

## Implemented — Phase 3 (betting, settlement, admin match control)
- **Placement** (`services/betting.js`, `POST /api/bets`): singles and multiples (2–10 legs, never two legs of
  one match), all checks in one BEGIN IMMEDIATE transaction against server state: account active, market open,
  match not suspended, selection available, stake min/max, balance, max payout (with a max-stake hint).
  Client odds are only compared: a difference → **409 ODDS_CHANGED** with the new prices and nothing written;
  `acceptOddsChanges` places at the server price. Idempotency key per user: replays return the original bet,
  a different body with the same key → 409. Multiple total = product rounded down to 0.01 (BigInt).
- **Settlement** (`services/settlement.js`): one idempotent `settleMatch` — selection results from the same
  `resolve` rules as pricing; bets re-evaluated and only the credit difference booked (first time
  `bet_win`/`bet_refund`, corrections `bet_resettle`). A lost leg settles a multiple at once; void legs count
  1.00; all-void → refund; DNB draw → refund. Runs inside the same transaction that finishes the match.
- **Re-settlement** on admin result override: winners debited / losers credited; debits capped at the balance,
  the uncollected rest returned to the admin and written in the audit log (approved Phase 0 rule).
- **Admin match API**: list/filter, detail with per-selection liability, manual match, set/override result,
  void, suspend/reopen match or market, manual odds override/clear (an override that would give players an edge
  makes the selection unavailable), teams, bets list. Every action audited.
- **My bets**: `GET /api/me/bets?status=open|settled|won|lost|void`, `GET /api/me/bets/:id`. Socket events
  `bet:placed`, `bet:settled` to the user's room.

## Implemented — Phase 2 (odds engine, matches, sports API)
- **Goal model** (`server/services/odds/model.js`): λ from fictional team ratings (home advantage), each half an
  independent Poisson (first half 45 % of λ). One joint (HT, FT) distribution serves pre-match and in-play
  (remaining λ scales with the minutes left, current score and known HT score are fixed).
- **Markets** (`odds/markets.js`): 22 markets / 78 selections per match — 1X2, DC, DNB, O/U 0.5–4.5, BTTS,
  correct score 0-0…4-4 + other, Asian handicap ±0.5/±1.5/±2.5, HT 1X2, HT/FT, team totals 0.5/1.5.
  **Probabilities are computed with the same `resolve` rules that will settle bets**, so a price cannot disagree
  with its settlement (a fast `winnerKey` path is proven identical to `resolve` by an exhaustive test).
- **Pricing** (`odds/pricing.js`): odds = 1 / (p × (1 + margin)) rounded down to 0.01, clamped 1.01–500, margins
  per market type from settings. A selection is offered only if the house keeps an edge (p × odds < 1); impossible
  or certain selections and over-generous admin overrides are marked unavailable.
- **Engine** (`sports/engine.js`): creates markets, reprices from match state, writes only changed selections +
  odds history (last 50), emits only changes; decided markets close for good; admin-suspended markets and manual
  odds are respected; random walk ±1–3 % with mean reversion within ±25 %.
- **Scheduler** (`sports/scheduler.js`): ≥12 upcoming fixtures from 4 fictional leagues (40 fictional teams),
  kickoffs 2–5 min apart, no team in two matches; kickoff → 90 simulated minutes in `real_minutes` (frozen per
  match) → full time; goals sampled per minute from the same model; goal → all markets suspended 10 s; HT recorded;
  finished hook for settlement. **Restart-safe:** each minute is one guarded transaction; catch-up after downtime
  never duplicates goals and finishes once. Pre-match walks are spread (max 4 per second) so the event loop stays free.
- **OddsProvider** interface with `SimulatedProvider` (default, `ODDS_PROVIDER=simulated`); real feeds pluggable later.
- **Sports API**: `/api/sports/leagues`, `/matches?status=live|upcoming|finished&league=`, `/matches/:id`,
  `/results`, `/selections/:id/history`.
- **Sockets**: `odds` (match room: all changes; `sports` room: main markets only), `market:status`, `match:update`,
  `match:goal`, `match:list`.

## Implemented — Phase 1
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
- `npm test`: **159 tests, 159 pass, 0 fail** (Linux, Node 22.23.5; ~10 s). Phase 7 adds the session-secret test.
- Phase 5 added the dashboard test (per-product
  stakes/payouts/GGR equal the ledger; exposure; users; virtual supply; admin rounds endpoint).
- **Browser, Phase 5:** a client account is refused at the admin login; admin dashboard; user detail → credit
  1000 ALL with reason + confirmation → **the player's open tab showed 500 → 1 500 ALL without reload**; match page:
  manual odds 1.50 and market suspension; set result 2:1 (1:0) → finished and settled; settings save; audit log
  lists settings.update, match.result, market.suspend, odds.override, balance.credit; client gets 403 on
  `/api/admin/users`.
- Phase 6 added:
  - server ≡ browser verifier for floats, dice, roulette, mines, crash and SHA-256 on 40 vectors; spec vector;
  - formulas: dice multipliers and RTP ≤ 0.99 for every chance, mines multipliers, roulette layouts
    (37/60/14/23/11 legal groups), illegal layouts, 0 on outside bets, crash formula/curve/timing;
  - **empirical RTP over 100 000 rounds each: dice ≈ 0.99, roulette ≈ 36/37 (numbers uniform), mines ≈ 0.99,
    KÇK Rocket ≈ 0.97 at 2.00x and 1.50x** (4 standard errors);
  - API: ledger debits/credits, idempotent replay, nonce, validation, disabled game, max payout, roulette chips,
    mines positions hidden while active / revealed after, one active round, seed lock, **rotation → every past
    round recomputed by the browser verifier**, Rocket slots, betting window, **server-clock cash-out**, exact
    auto cash-out, too-late cash-out refused, chain/commitment verification, restart refund, ledger integrity.
- Phase 4 added an i18n test (both languages have the same keys; every key used in the client exists).
- **Browser, Phase 6:** lobby (4 games), dice roll (27.67 on screen = 27.67 from the /fair verifier with matching
  hash), roulette red + 17 spin, mines pick + cash-out (+112 ALL), Rocket bet with auto 1.10x that crashed at
  1.07x (lost, correct), /fair rotate + dice and crash-chain verification ✔, mobile Rocket/roulette; 0 console errors.
- **Browser (Chromium via Playwright, real server):** mobile 390 px and desktop 1440 px: home renders 12 fixtures,
  register → 500 ALL in the header, odds click → slip → place → 450 ALL, My bets shows the bet, match page shows all
  markets, desktop sidebar slip with a 2-leg multiple; on a live match the minute advanced 4' → 6' and 22 odds
  buttons flashed within 15 s without reload; **0 console errors**.
- Phase 3 added:
  - money math (multiple rounding, BigInt 10×500.00), bet outcome rules;
  - placement: debit via ledger, 10 validation errors with no side effects, 401 anonymous, odds-changed 409 /
    accept, idempotent replays (5 parallel identical requests → 1 bet, charged once), key reuse conflict,
    **20 parallel bets on 500 ALL → exactly 10**, multiple totals, max payout, suspended market, manual odds,
    edge-giving override → unavailable;
  - **settlement of a bet on every selection of a match for HT 1-0 / FT 2-1 and HT 0-0 / FT 5-5** (incl. CS other,
    DNB refunds, AH, HT/FT, team totals), balance = expected payouts, idempotent re-run books nothing, automatic
    settlement at simulated full time, multiples with lost/void legs, void match refunds, **re-settlement with a
    capped debit + audit and flip-back**, ledger integrity after each; admin liability, manual match, validation.
- Phase 2 added:
  - model: Poisson vectors, distribution sums to 1 in 8 pre-match/in-play states, FT goals exactly Poisson(λ),
    HT = Poisson(0.45λ), simulator minute rates add up to λ;
  - every market's fair probabilities sum to 1 (double chance to 2) in all states; cross-market identities
    (DC = 1X2 sums, DNB, AH ±0.5 = 1X2/DC, AH ±1.5/2.5, O/U, BTTS, team totals, CS, HT/FT marginals = HT and FT 1X2);
  - pricing: exact rounding (1.85 stays 1.85), clamps, implied book ≥ 1 + margin and within the rounding bound,
    **house edge on every offered selection across 400 random in-play states (>10 000 selections)**;
  - settlement rules: 43 fixed cases incl. AH, HT, HT/FT, CS "other", DNB void; one winner per market;
  - **Monte Carlo: 20 000 simulated matches match the model's 1X2 / O2.5 / BTTS / HT-draw probabilities** (so the
    simulator and the prices agree and the margin is a real edge);
  - scheduler: fixtures, random walk bounds/history/emits, full match lifecycle, minute guard, goal suspension
    window, decided markets stay closed, **restart mid-match on a file DB: catch-up, no duplicate goals, finish once**;
  - sports API + sockets: lists, filter, detail ordering, 404, live/finished transitions, room filtering, match:update.
- Manual: running server creates 12 fixtures, API answers in 3–9 ms during repricing, realistic prices.
- Phase 1 tests (46):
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
- Nothing known to be half-done.

## Missing
- Optional extra game (Plinko or Keno) from Phase 7 — not built (it was marked "if time allows").
- **Not tested on Windows 11 yet**: every run so far was on Linux (Node 22). Paths, scripts and the npm test glob
  are written for PowerShell/cmd, but please run `npm install`, `npm test`, `npm run seed`, `npm start` once.

## Out of scope for v1 (future)
- Cash-out on sports bets. Paying bets on markets decided before full time (they settle at full time).
- Real-data fixtures/odds provider: the `OddsProvider` interface is ready (`ODDS_PROVIDER` in `.env`); it needs a
  licensed data feed and an API key. Scraping bookmakers is excluded.

## Known issues / notes
- pm2 file is `ecosystem.config.cjs` (ES-module project; a `.js` config would not load) — deviation from the spec.
- Admin ledger rows use `reference_type='admin'`, `reference_id=<admin id>`; the audit row holds the ledger id.
- Re-settlement debits are capped at the user's balance (approved rule); the uncollected part is reported to the
  admin and stored in the audit log.
- Crash multipliers are capped at 10 000x and payouts at `max_payout`; floating-point rounding can make a crash
  point 0.01x lower than exact real arithmetic (same result on server and verifier).
- Data grows over time (≈ 8 finished matches per hour with their markets). Fine for a demo; an archive/cleanup
  job for old matches without bets would be a sensible future addition.
- The KÇK Rocket player list shows usernames publicly (by design, like the spec's "live list of players").
- Admin block / void ask for the reason with the browser's `prompt()` dialog (functional, not styled).

## Next step
- Run it once on Windows 11 and report anything that differs. Optional next work: Plinko/Keno, old-match archive,
  real-data provider.
