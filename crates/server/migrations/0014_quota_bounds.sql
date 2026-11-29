-- A user's daily quota reads the setting within the bounds the admin can
-- save, 1 to 200, as the settings module does: both read the same value.
CREATE OR REPLACE FUNCTION quota_limit(user_id BIGINT) RETURNS INTEGER
LANGUAGE sql STABLE AS $$
    SELECT COALESCE(
        users.daily_quota,
        (
            SELECT GREATEST(1, LEAST(floor(value::numeric), 200))::int
            FROM settings
            WHERE key = 'quota_per_user_day' AND jsonb_typeof(value) = 'number'
        ),
        10
    )
    FROM users WHERE users.id = user_id
$$;
