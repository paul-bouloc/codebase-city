-- Who launched an analysis, and what it costs them: 1 reserved at launch,
-- its final cost once done, 0 when it fails or is cancelled. A day's quota
-- is the sum of the costs of the analyses launched that day (UTC). Analyses
-- launched by tools have no launcher and cost nothing.
ALTER TABLE analyses
    ADD COLUMN requested_by BIGINT REFERENCES users ON DELETE SET NULL,
    ADD COLUMN cost INTEGER NOT NULL DEFAULT 0 CHECK (cost >= 0);

-- A launcher's analyses of the day, and their one under way.
CREATE INDEX analyses_requester ON analyses (requested_by, queued_at)
    WHERE requested_by IS NOT NULL;
-- The site's analyses of the day.
CREATE INDEX analyses_queued_at ON analyses (queued_at);

ALTER TABLE users
    -- Analyses a day for this user; NULL takes `quota_per_user_day`.
    ADD COLUMN daily_quota INTEGER CHECK (daily_quota >= 0),
    -- A blocked user cannot launch analyses.
    ADD COLUMN blocked_at TIMESTAMPTZ;

-- Analyses a day per user, and for the whole site.
INSERT INTO settings (key, value) VALUES
    ('quota_per_user_day', '10'),
    ('quota_site_day', '200');

-- A user's daily quota: their own, else the setting, else 10.
CREATE FUNCTION quota_limit(user_id BIGINT) RETURNS INTEGER
LANGUAGE sql STABLE AS $$
    SELECT COALESCE(
        users.daily_quota,
        (
            SELECT LEAST(GREATEST(floor(value::numeric), 0), 1000000)::int
            FROM settings
            WHERE key = 'quota_per_user_day' AND jsonb_typeof(value) = 'number'
        ),
        10
    )
    FROM users WHERE users.id = user_id
$$;
