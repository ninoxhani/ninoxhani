-- 002_sports — flags the odds engine needs.
-- selections.available: 0 when a selection must not be offered (impossible/certain outcome, or the
--   1.01 floor would give the player an edge, or an admin override no longer keeps a house edge).
-- markets.decided: 1 when the outcome is already certain in-play; such a market never reopens.
ALTER TABLE selections ADD COLUMN available INTEGER NOT NULL DEFAULT 1;
ALTER TABLE markets ADD COLUMN decided INTEGER NOT NULL DEFAULT 0;
CREATE INDEX ix_markets_match ON markets(match_id);
CREATE INDEX ix_selections_market ON selections(market_id);
CREATE INDEX ix_match_events_match ON match_events(match_id, id);
