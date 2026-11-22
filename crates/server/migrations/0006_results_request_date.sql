-- Cities of one repository are ranked by when they were asked for: the
-- commit asked for last is the last one seen on the default branch, even
-- after a force-push to an older commit or with a wrong commit date. The
-- commit date stays, to tell how old a city is.
ALTER TABLE results ADD COLUMN requested_at TIMESTAMPTZ;
UPDATE results SET requested_at = created_at;
ALTER TABLE results ALTER COLUMN requested_at SET NOT NULL;

DROP INDEX results_latest;
CREATE INDEX results_latest ON results (repo_id, requested_at DESC, created_at DESC, id DESC);
