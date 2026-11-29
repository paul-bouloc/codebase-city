-- The guards of an ingestion and the analysis timeout become settings,
-- at the values they had in the code: nothing changes until the admin does.
INSERT INTO settings (key, value) VALUES
    ('archive_mb', '512'),
    ('unpacked_gb', '2.5'),
    ('kept_mb', '400'),
    ('max_files', '50000'),
    ('download_seconds', '60'),
    ('analysis_seconds', '180')
ON CONFLICT (key) DO NOTHING;

-- The limit a failed analysis went over, as it was then: bytes or a count.
-- Its message keeps it after the setting changes.
ALTER TABLE analyses ADD COLUMN failure_limit BIGINT;
