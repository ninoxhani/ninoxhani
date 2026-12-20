-- KÇK Zone — reference schema (Phase 0 draft).
-- In Phase 1 this becomes server/db/migrations/001_init.sql.
-- Conventions:
--   * Money: INTEGER lekë (ALL). Never REAL.
--   * Odds: INTEGER hundredths (1.85 -> 185).
--   * Game multipliers: INTEGER ten-thousandths (1.9800x -> 19800). Crash points: INTEGER hundredths.
--   * Handicap / total lines: INTEGER tenths (2.5 -> 25, -1.5 -> -15).
--   * Timestamps: INTEGER unix epoch milliseconds (UTC).
--   * Probabilities are REAL (not money; only used to derive odds).
-- Connection pragmas (set in code, not here): journal_mode=WAL, foreign_keys=ON,
--   busy_timeout=5000, synchronous=NORMAL.

CREATE TABLE schema_migrations (
  version     INTEGER PRIMARY KEY,
  name        TEXT    NOT NULL,
  applied_at  INTEGER NOT NULL
);

-- ───────────────────────── Users & auth ─────────────────────────
CREATE TABLE users (
  id               INTEGER PRIMARY KEY,
  username         TEXT    NOT NULL UNIQUE COLLATE NOCASE
                           CHECK (length(username) BETWEEN 3 AND 20),
  password_hash    TEXT    NOT NULL,
  role             TEXT    NOT NULL DEFAULT 'client' CHECK (role IN ('client','admin')),
  status           TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active','blocked')),
  balance          INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0),
  lang             TEXT    NOT NULL DEFAULT 'sq' CHECK (lang IN ('sq','en')),
  failed_logins    INTEGER NOT NULL DEFAULT 0,
  locked_until     INTEGER,                       -- lockout after repeated failed logins
  session_version  INTEGER NOT NULL DEFAULT 0,    -- bump to kill all sessions (block, password change/reset)
  created_at       INTEGER NOT NULL,
  last_login_at    INTEGER
);

-- express-session store (custom Store over better-sqlite3, same DB file)
CREATE TABLE sessions (
  sid      TEXT    PRIMARY KEY,
  sess     TEXT    NOT NULL,      -- JSON
  expires  INTEGER NOT NULL
);
CREATE INDEX ix_sessions_expires ON sessions(expires);

-- ───────────────────────── Ledger (append-only) ─────────────────────────
CREATE TABLE ledger (
  id              INTEGER PRIMARY KEY,
  user_id         INTEGER NOT NULL REFERENCES users(id),
  amount          INTEGER NOT NULL CHECK (amount <> 0),
  balance_after   INTEGER NOT NULL CHECK (balance_after >= 0),
  type            TEXT    NOT NULL CHECK (type IN (
                    'signup_bonus','admin_credit','admin_debit',
                    'bet_stake','bet_win','bet_refund','bet_resettle',
                    'game_stake','game_win','game_refund')),
  reference_type  TEXT    CHECK (reference_type IN ('signup','admin','bet','game_round')),
  reference_id    INTEGER,
  reason          TEXT,
  created_by      INTEGER REFERENCES users(id),   -- admin id for admin_*; NULL = system
  created_at      INTEGER NOT NULL
);
CREATE INDEX ix_ledger_user ON ledger(user_id, id DESC);
CREATE INDEX ix_ledger_type_time ON ledger(type, created_at);
-- DB-level guard against double stake / double payout / double refund.
-- bet_resettle (admin result override) and admin_* are intentionally excluded.
CREATE UNIQUE INDEX ux_ledger_once ON ledger(type, reference_type, reference_id)
  WHERE type IN ('signup_bonus','bet_stake','bet_win','bet_refund','game_stake','game_win','game_refund');

CREATE TRIGGER trg_ledger_no_update BEFORE UPDATE ON ledger
BEGIN SELECT RAISE(ABORT, 'ledger is append-only'); END;
CREATE TRIGGER trg_ledger_no_delete BEFORE DELETE ON ledger
BEGIN SELECT RAISE(ABORT, 'ledger is append-only'); END;

-- ───────────────────────── Settings & audit ─────────────────────────
CREATE TABLE settings (
  key         TEXT    PRIMARY KEY,
  value       TEXT    NOT NULL,                  -- JSON-encoded
  updated_at  INTEGER NOT NULL,
  updated_by  INTEGER REFERENCES users(id)
);

CREATE TABLE audit_log (
  id            INTEGER PRIMARY KEY,
  admin_id      INTEGER NOT NULL REFERENCES users(id),
  action        TEXT    NOT NULL,      -- e.g. 'balance.credit','user.block','match.result','odds.override','settings.update'
  target_type   TEXT,                  -- 'user','match','market','selection','settings'
  target_id     INTEGER,
  payload_json  TEXT,
  ip            TEXT,
  created_at    INTEGER NOT NULL
);
CREATE INDEX ix_audit_time   ON audit_log(created_at DESC);
CREATE INDEX ix_audit_admin  ON audit_log(admin_id, created_at DESC);
CREATE INDEX ix_audit_target ON audit_log(target_type, target_id);
CREATE TRIGGER trg_audit_no_update BEFORE UPDATE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
CREATE TRIGGER trg_audit_no_delete BEFORE DELETE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;

-- ───────────────────────── Sports ─────────────────────────
CREATE TABLE teams (
  id              INTEGER PRIMARY KEY,
  name            TEXT NOT NULL UNIQUE,
  short_name      TEXT NOT NULL,
  league_name     TEXT NOT NULL,
  rating_attack   REAL NOT NULL CHECK (rating_attack  > 0),
  rating_defense  REAL NOT NULL CHECK (rating_defense > 0)
);
CREATE INDEX ix_teams_league ON teams(league_name);

CREATE TABLE matches (
  id              INTEGER PRIMARY KEY,
  league_name     TEXT    NOT NULL,
  home_team_id    INTEGER NOT NULL REFERENCES teams(id),
  away_team_id    INTEGER NOT NULL REFERENCES teams(id),
  kickoff_at      INTEGER NOT NULL,
  status          TEXT    NOT NULL DEFAULT 'scheduled'
                          CHECK (status IN ('scheduled','live','finished','void')),
  minute          INTEGER NOT NULL DEFAULT 0 CHECK (minute BETWEEN 0 AND 90),
  home_goals      INTEGER NOT NULL DEFAULT 0,
  away_goals      INTEGER NOT NULL DEFAULT 0,
  ht_home_goals   INTEGER,
  ht_away_goals   INTEGER,
  lambda_home     REAL    NOT NULL,          -- current pre-match expected goals (random-walked)
  lambda_away     REAL    NOT NULL,
  real_minutes    INTEGER NOT NULL,          -- MATCH_REAL_MINUTES frozen at creation (speed change never shifts a running clock)
  source          TEXT    NOT NULL DEFAULT 'auto' CHECK (source IN ('auto','manual')),
  suspended_until INTEGER,                   -- goal suspension window
  result_overridden INTEGER NOT NULL DEFAULT 0,
  settled_at      INTEGER,
  created_at      INTEGER NOT NULL,
  CHECK (home_team_id <> away_team_id)
);
CREATE INDEX ix_matches_status_kickoff ON matches(status, kickoff_at);

-- Goals / HT / FT / overrides. Lets restart logic and admin views reconstruct the timeline.
CREATE TABLE match_events (
  id          INTEGER PRIMARY KEY,
  match_id    INTEGER NOT NULL REFERENCES matches(id),
  minute      INTEGER NOT NULL,
  seq         INTEGER NOT NULL DEFAULT 0,      -- >1 event in the same minute
  type        TEXT    NOT NULL CHECK (type IN ('kickoff','goal','ht','ft','void','result_override')),
  team        TEXT    CHECK (team IN ('home','away')),
  payload_json TEXT,
  created_at  INTEGER NOT NULL,
  UNIQUE (match_id, minute, seq)
);

CREATE TABLE markets (
  id        INTEGER PRIMARY KEY,
  match_id  INTEGER NOT NULL REFERENCES matches(id),
  type      TEXT    NOT NULL CHECK (type IN (
              '1X2','DC','DNB','OU','BTTS','CS','AH','HT1X2','HTFT','TT_HOME','TT_AWAY')),
  line      INTEGER,                            -- tenths; NULL for line-less markets
  status    TEXT    NOT NULL DEFAULT 'open' CHECK (status IN ('open','suspended','settled','void')),
  admin_suspended INTEGER NOT NULL DEFAULT 0    -- engine must not auto-reopen an admin-suspended market
);
CREATE UNIQUE INDEX ux_markets ON markets(match_id, type, IFNULL(line, -9999));

CREATE TABLE selections (
  id           INTEGER PRIMARY KEY,
  market_id    INTEGER NOT NULL REFERENCES markets(id),
  key          TEXT    NOT NULL,               -- '1','X','2','1X','over','under','yes','no','home','away','2-1','other','1/X',...
  probability  REAL    NOT NULL CHECK (probability >= 0 AND probability <= 1),
  odds         INTEGER NOT NULL CHECK (odds BETWEEN 101 AND 50000),
  manual_odds  INTEGER CHECK (manual_odds IS NULL OR manual_odds BETWEEN 101 AND 50000),
  result       TEXT    NOT NULL DEFAULT 'pending' CHECK (result IN ('pending','won','lost','void')),
  updated_at   INTEGER NOT NULL,
  UNIQUE (market_id, key)
);
-- effective odds everywhere = COALESCE(manual_odds, odds)

CREATE TABLE odds_history (
  id            INTEGER PRIMARY KEY,
  selection_id  INTEGER NOT NULL REFERENCES selections(id),
  odds          INTEGER NOT NULL,
  created_at    INTEGER NOT NULL
);
CREATE INDEX ix_odds_history_sel ON odds_history(selection_id, id DESC);  -- pruned to last N per selection

-- ───────────────────────── Betting ─────────────────────────
CREATE TABLE bets (
  id               INTEGER PRIMARY KEY,
  user_id          INTEGER NOT NULL REFERENCES users(id),
  type             TEXT    NOT NULL CHECK (type IN ('single','multiple')),
  stake            INTEGER NOT NULL CHECK (stake > 0),
  total_odds       INTEGER NOT NULL CHECK (total_odds >= 100),   -- at placement
  potential_win    INTEGER NOT NULL,
  payout           INTEGER,                                       -- actual, set at settlement
  status           TEXT    NOT NULL DEFAULT 'open' CHECK (status IN ('open','won','lost','void')),
  idempotency_key  TEXT    NOT NULL,
  created_at       INTEGER NOT NULL,
  settled_at       INTEGER,
  UNIQUE (user_id, idempotency_key)
);
CREATE INDEX ix_bets_user ON bets(user_id, id DESC);
CREATE INDEX ix_bets_status ON bets(status);

CREATE TABLE bet_selections (
  id                 INTEGER PRIMARY KEY,
  bet_id             INTEGER NOT NULL REFERENCES bets(id),
  selection_id       INTEGER NOT NULL REFERENCES selections(id),
  match_id           INTEGER NOT NULL REFERENCES matches(id),   -- denormalised for the rule below and for settlement lookup
  odds_at_placement  INTEGER NOT NULL,
  result             TEXT    NOT NULL DEFAULT 'pending' CHECK (result IN ('pending','won','lost','void')),
  UNIQUE (bet_id, match_id)            -- a multiple can never hold two legs from one match
);
CREATE INDEX ix_bet_sel_selection ON bet_selections(selection_id);
CREATE INDEX ix_bet_sel_match ON bet_selections(match_id);

-- ───────────────────────── Casino / provably fair ─────────────────────────
CREATE TABLE user_seeds (
  id                INTEGER PRIMARY KEY,
  user_id           INTEGER NOT NULL REFERENCES users(id),
  server_seed       TEXT    NOT NULL,        -- hex, 32 bytes; NEVER sent to client while active
  server_seed_hash  TEXT    NOT NULL,        -- sha256(server_seed) hex, shown before play
  client_seed       TEXT    NOT NULL,
  nonce             INTEGER NOT NULL DEFAULT 0,
  status            TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active','revealed')),
  created_at        INTEGER NOT NULL,
  revealed_at       INTEGER
);
CREATE UNIQUE INDEX ux_user_seeds_active ON user_seeds(user_id) WHERE status = 'active';

-- Global crash seed chain: h[i-1] = sha256(h[i]); rounds consume from the highest index down,
-- so each revealed hash's sha256 equals the previously revealed one. Commitment published at chain creation.
CREATE TABLE crash_chain (
  idx   INTEGER PRIMARY KEY,
  hash  TEXT    NOT NULL UNIQUE,
  used  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE crash_rounds (
  id               INTEGER PRIMARY KEY,
  chain_idx        INTEGER NOT NULL UNIQUE REFERENCES crash_chain(idx),
  crash_point      INTEGER NOT NULL CHECK (crash_point >= 100),  -- hundredths, computed at round creation, revealed at end
  status           TEXT    NOT NULL CHECK (status IN ('betting','running','crashed','aborted')),
  betting_ends_at  INTEGER NOT NULL,
  started_at       INTEGER,
  crashed_at       INTEGER,
  created_at       INTEGER NOT NULL
);

CREATE TABLE game_rounds (
  id                INTEGER PRIMARY KEY,
  user_id           INTEGER NOT NULL REFERENCES users(id),
  game              TEXT    NOT NULL CHECK (game IN ('dice','roulette','mines','crash')),
  stake             INTEGER NOT NULL CHECK (stake > 0),
  payout            INTEGER NOT NULL DEFAULT 0,
  multiplier        INTEGER,                    -- ten-thousandths
  -- per-user provably fair (dice/roulette/mines); server_seed filled only after rotation (reveal)
  user_seed_id      INTEGER REFERENCES user_seeds(id),
  server_seed_hash  TEXT,
  server_seed       TEXT,
  client_seed       TEXT,
  nonce             INTEGER,
  -- crash
  crash_round_id    INTEGER REFERENCES crash_rounds(id),
  slot              INTEGER CHECK (slot IN (1,2)),
  auto_cashout      INTEGER,                    -- hundredths
  state_json        TEXT,                       -- e.g. mines positions + revealed cells; never exposed while active
  status            TEXT    NOT NULL CHECK (status IN ('active','won','lost','refunded')),
  idempotency_key   TEXT,
  created_at        INTEGER NOT NULL,
  finished_at       INTEGER,
  UNIQUE (user_id, idempotency_key),
  UNIQUE (crash_round_id, user_id, slot)
);
CREATE INDEX ix_rounds_user ON game_rounds(user_id, id DESC);
CREATE INDEX ix_rounds_game_time ON game_rounds(game, created_at);
CREATE UNIQUE INDEX ux_mines_one_active ON game_rounds(user_id) WHERE game = 'mines' AND status = 'active';
