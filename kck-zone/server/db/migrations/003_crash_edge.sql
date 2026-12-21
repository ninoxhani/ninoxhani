-- 003_crash_edge — store the house edge used for each crash round, so old rounds stay verifiable
-- after an admin changes the edge setting.
ALTER TABLE crash_rounds ADD COLUMN edge_bp INTEGER NOT NULL DEFAULT 300;
