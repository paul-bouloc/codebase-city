-- The processor time an analysis took, in milliseconds, summed over its
-- threads. Analyses run before it was measured count 0.
ALTER TABLE analyses ADD COLUMN cpu_ms BIGINT NOT NULL DEFAULT 0 CHECK (cpu_ms >= 0);

-- When the admin last gave a user their day back: the analyses launched
-- before it no longer count in that day's quota. The site's cap still
-- counts them.
ALTER TABLE users ADD COLUMN usage_reset_at TIMESTAMPTZ;

-- Where a user's quota of the day of `at` starts counting: midnight UTC,
-- or later when the admin reset that day's usage. A reset of another day
-- changes nothing.
CREATE FUNCTION usage_start(user_id BIGINT, at TIMESTAMPTZ) RETURNS TIMESTAMPTZ
LANGUAGE sql STABLE AS $$
    SELECT GREATEST(
        date_trunc('day', at, 'UTC'),
        (
            SELECT users.usage_reset_at FROM users
            WHERE users.id = user_id
              AND users.usage_reset_at < date_trunc('day', at, 'UTC') + interval '1 day'
        )
    )
$$;
