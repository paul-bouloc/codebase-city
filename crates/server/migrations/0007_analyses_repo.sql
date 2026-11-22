-- Removing a repository removes its analyses: find them without a scan.
CREATE INDEX analyses_repo ON analyses (repo_id);
