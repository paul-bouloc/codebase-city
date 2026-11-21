-- Cities of one repository are ranked by the date of their commit, not by
-- when they were analyzed: a late rerun of an old commit must not pass for
-- the newest city. Results stored before this only know when they were made.
ALTER TABLE results ADD COLUMN committed_at TIMESTAMPTZ;
UPDATE results SET committed_at = created_at;
ALTER TABLE results ALTER COLUMN committed_at SET NOT NULL;

DROP INDEX results_latest;
CREATE INDEX results_latest ON results (repo_id, committed_at DESC, created_at DESC, id DESC);

-- Analyzer versions are compared as numbers (0.10.0 after 0.9.0), so they
-- must read as some.dotted.numbers.
ALTER TABLE results ADD CONSTRAINT results_analyzer_version
    CHECK (analyzer_version ~ '^[0-9]{1,9}(\.[0-9]{1,9}){0,3}$');
