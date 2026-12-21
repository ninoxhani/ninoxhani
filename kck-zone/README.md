# KÇK Zone — DEMO

**DEMO — virtual money only / DEMO — vetëm para virtuale.**
A school/personal learning project: a sports-betting and casino web app where every balance is virtual
("ALL" / "Lekë") and has **no monetary value**. There are no deposits, withdrawals, payment providers or
cash-in/cash-out flows. Balances change only through bets, games and admin adjustments, and every change is a
row in an append-only ledger. All teams and leagues are fictional.

Progress and test evidence: [STATUS.md](STATUS.md). Design: [docs/PLAN.md](docs/PLAN.md),
[docs/API.md](docs/API.md), [docs/schema.sql](docs/schema.sql).

## What is inside
- **Sports**: 4 fictional leagues, 40 teams, at least 12 upcoming matches at all times, simulated live matches
  24/7 (goals, half-time, full-time), 22 markets per match (1X2, double chance, draw no bet, over/under 0.5–4.5,
  both teams to score, correct score, Asian handicap, half-time 1X2, HT/FT, team totals) priced from one Poisson
  model with a configurable margin. Odds and scores update live over Socket.IO.
- **Betting**: singles and multiples, odds-change protection, idempotent placement, automatic settlement at full
  time, void handling, admin result override with re-settlement.
- **Casino** (provably fair): Dice, Roulette (European), Mines and **KÇK Rocket** (an original crash game with
  shared live rounds). `/fair` verifies any round in your own browser.
- **Client**: Albanian/English, mobile-first, bet slip, my bets, transactions, profile.
- **Admin** (`/admin`): dashboard (stakes, payouts, virtual GGR per product), users (credit/debit with reason,
  block, reset password), matches (manual odds, suspend, set result, void, liability), settings, audit log.

## Requirements
- **Node.js 22 LTS or 24 LTS** (`node -v`). Older versions are refused by `better-sqlite3` 13 and `helmet` 9.
- Windows 11 (PowerShell), macOS or Linux. No compiler needed: `better-sqlite3` and `bcrypt` install prebuilt
  binaries for Node 22/24 on x64.

## Run on Windows (PowerShell)
```powershell
# Node.js LTS, if you do not have it yet (or download it from nodejs.org):
winget install OpenJS.NodeJS.LTS

cd kck-zone
npm install
Copy-Item .env.example .env
notepad .env            # set ADMIN_PASSWORD (at least 10 characters)
npm run seed            # creates data\kck.db, default settings, fictional teams and the admin
npm start
```
Open **http://localhost:3000** (players) and **http://localhost:3000/admin** (log in with ADMIN_USERNAME /
ADMIN_PASSWORD from `.env`). Stop the server with `Ctrl+C`.

Tip: matches last `MATCH_REAL_MINUTES` real minutes (default 10). For quick testing set `MATCH_REAL_MINUTES=1` in
`.env` **before the first seed**, or change "Real minutes per match" in Admin → Settings (applies to new matches).

## Commands
| Command | What it does |
|---|---|
| `npm start` | start the server |
| `npm run dev` | start with auto-restart on file changes (`node --watch`) |
| `npm run seed` | migrations + default settings + teams + first admin from `.env` (safe to run again) |
| `npm test` | all tests (`node:test` + supertest), ~10 s |
| `npm run check:ledger` | integrity check: every balance equals the sum of that user's ledger rows (exit code 1 if not) |
| `npm run reset-db -- --yes` | delete the database (then run `npm run seed`) |

## Configuration (`.env`)
| Variable | Meaning |
|---|---|
| `PORT`, `HOST` | where the server listens (default 3000, 0.0.0.0) |
| `DB_PATH` | SQLite file (default `./data/kck.db`) |
| `SESSION_SECRET` | ≥ 32 random characters. **Required in production.** In development it is generated once into `data/.session-secret` if empty |
| `TRUST_PROXY` | `1` behind nginx/Caddy (needed for correct client IPs and Secure cookies) |
| `ADMIN_USERNAME`, `ADMIN_PASSWORD` | first admin, created by `npm run seed` |
| `MATCH_REAL_MINUTES` | default length of a simulated 90-minute match in real minutes |
| `BCRYPT_COST` | password hashing cost (12; must be ≥ 12 in production) |

Everything else (stakes, margins, house edges, games on/off, lockout) is in **Admin → Settings**.

## Run 24/7 on a VPS (Ubuntu example)
Any VPS with SSH and Node 22 works (shared hosting without Node.js cannot run this app).
```bash
git clone <your repo> && cd <repo>/kck-zone
npm ci --omit=dev
cp .env.example .env
# edit .env: NODE_ENV=production, SESSION_SECRET=<node -e "console.log(require('crypto').randomBytes(32).toString('hex'))">,
#            TRUST_PROXY=1, ADMIN_PASSWORD=...
npm run seed
sudo npm i -g pm2
pm2 start ecosystem.config.cjs && pm2 save && pm2 startup
```
Keep **one** instance (the ecosystem file uses fork mode, 1 instance): the match scheduler, odds engine and
crash game run inside the process and SQLite has one writer.

nginx in front (HTTPS, WebSocket upgrade for Socket.IO):
```nginx
server {
  server_name demo.example.com;
  location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
  }
}
```
Then `sudo certbot --nginx -d demo.example.com`. In production cookies are `Secure`, so the site must be served
over HTTPS. If strangers can reach it, consider an 18+ notice and invite-only registration: it is still a
gambling-style app, even with virtual money.

## How the important parts work (short)
- **Money**: integers only (lekë); odds in hundredths (1.85 → 185); multiples multiply and round down to 0.01.
  Every balance change is one ledger row plus the balance update in the same `BEGIN IMMEDIATE` transaction; the DB
  itself refuses negative balances, edits to ledger rows and a second payout for the same bet or round.
- **Odds**: team ratings → expected goals → Poisson score distribution (halves 45 % / 55 %); every market's price
  comes from the same rules that later settle it; margin per market type; odds rounded down; a selection is only
  offered if the house keeps an edge. Pre-match prices drift every 30 s; in-play prices follow the clock and score;
  markets close for 10 s after a goal and for good once decided.
- **Restart safety**: each simulated minute is one guarded transaction, so a restart catches up without duplicate
  goals or double settlement; an unfinished KÇK Rocket round is aborted and its bets refunded.
- **Provably fair**: per-user server seed (its SHA-256 shown before play), your client seed and a nonce;
  results = HMAC-SHA256 bytes. Rotate the seed in `/fair` to reveal the old one and re-compute every round in the
  browser. KÇK Rocket uses a pre-committed SHA-256 hash chain.

## Project layout
```
kck-zone/
  server/   app.js, index.js, config.js, context.js, db/ (migrations, session store), middleware/, routes/,
            sockets/, services/ (ledger, settings, users, odds/, sports/, betting, settlement, games/, dashboard)
  public/   client SPA (index.html, css/, js/, i18n/sq.json, i18n/en.json), admin/ (admin SPA)
  scripts/  seed.js, reset-db.js, check-ledger.js
  tests/    unit/ and api/ (node:test + supertest)
  docs/     PLAN.md, API.md, schema.sql
```

## Troubleshooting
- **`EADDRINUSE`**: port 3000 is busy → set `PORT=3001` in `.env`.
- **`better-sqlite3` / `bcrypt` install errors**: check `node -v` (must be 22 or 24), delete `node_modules` and
  run `npm install` again.
- **Logged out after every restart**: set `SESSION_SECRET` in `.env` (or keep the generated `data/.session-secret`).
- **Start again from zero**: `npm run reset-db -- --yes` then `npm run seed`.
