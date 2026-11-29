-- How the last run of an analysis went: when each step began and ended,
-- and what it measured. Written as the run goes, for the admin; unknown for
-- the analyses run before it was kept.
ALTER TABLE analyses ADD COLUMN report JSONB;
