# KÇK Zone — DEMO

**DEMO — virtual money only / DEMO — vetëm para virtuale.**
A school/personal learning project: a sports-betting and casino web app where every balance is virtual
("ALL" / "Lekë") and has **no monetary value**. There are no deposits, withdrawals or payment providers.
Balances change only through bets, games and admin adjustments, and every change is recorded in the ledger.

Progress: see [STATUS.md](STATUS.md). Design: [docs/PLAN.md](docs/PLAN.md), [docs/API.md](docs/API.md), [docs/schema.sql](docs/schema.sql).

## Requirements
- Node.js **22 LTS or 24 LTS** (`node -v`)
- Windows 11 / PowerShell, macOS or Linux. `better-sqlite3` and `bcrypt` install from prebuilt binaries; no compiler needed on Node 22/24 x64.

## Run locally (Windows PowerShell)
```powershell
cd kck-zone
npm install
Copy-Item .env.example .env
# Edit .env: set ADMIN_PASSWORD (min 10 chars). SESSION_SECRET is optional in development.
npm run seed        # creates data\kck.db, default settings and the first admin
npm start           # http://localhost:3000   admin: http://localhost:3000/admin
```
Development with auto-restart: `npm run dev`.

## Scripts
| Command | What it does |
|---|---|
| `npm start` | start the server |
| `npm run dev` | start with `node --watch` |
| `npm run seed` | migrations + default settings + first admin from `.env` (safe to repeat) |
| `npm test` | all tests (`node:test` + supertest) |
| `npm run check:ledger` | integrity check: every `users.balance` equals the sum of that user's ledger rows |
| `npm run reset-db -- --yes` | delete the database file (then run `npm run seed`) |

## Production (VPS, 24/7)
```bash
npm ci --omit=dev
cp .env.example .env    # NODE_ENV=production, SESSION_SECRET (32+ chars), TRUST_PROXY=1, ADMIN_PASSWORD
npm run seed
npm i -g pm2
pm2 start ecosystem.config.cjs && pm2 save && pm2 startup
```
Run behind nginx/Caddy with HTTPS (cookies are `Secure` in production). Keep **one** instance: the match
scheduler, odds engine and crash game run inside the process.

## Current state
Phase 1 (core) is done: database and migrations, authentication and roles, ledger, settings, admin user and
balance API, live balance over Socket.IO, tests. Sports, betting, the UIs and the games come in later phases;
see STATUS.md.
