-- The daily quota of a user without their own: the setting within the
-- bounds the admin can save, 1 to 200, else 10. One reading for the quota
-- applied and the default the admin is shown.
CREATE FUNCTION default_quota() RETURNS INTEGER
LANGUAGE sql STABLE AS $$
    SELECT COALESCE(
        (
            SELECT GREATEST(1, LEAST(floor(value::numeric), 200))::int
            FROM settings
            WHERE key = 'quota_per_user_day' AND jsonb_typeof(value) = 'number'
        ),
        10
    )
$$;

CREATE OR REPLACE FUNCTION quota_limit(user_id BIGINT) RETURNS INTEGER
LANGUAGE sql STABLE AS $$
    SELECT COALESCE(users.daily_quota, default_quota())
    FROM users WHERE users.id = user_id
$$;

-- What a user launched: units of today's quota, then the analyses and
-- their processor time over the last `days` days. One reading for the
-- admin's list and the admin's page about one user.
CREATE FUNCTION user_usage(user_id BIGINT, days INTEGER)
RETURNS TABLE (today INTEGER, total BIGINT, cpu_ms BIGINT)
LANGUAGE sql STABLE AS $$
    SELECT
        COALESCE(sum(cost) FILTER (WHERE queued_at >= usage_start(user_id, now())), 0)::int,
        count(*) FILTER (WHERE queued_at >= now() - days * interval '1 day'),
        COALESCE(sum(analyses.cpu_ms) FILTER (WHERE queued_at >= now() - days * interval '1 day'), 0)::bigint
    FROM analyses
    WHERE requested_by = user_id
      AND queued_at >= LEAST(date_trunc('day', now(), 'UTC'), now() - days * interval '1 day')
$$;
