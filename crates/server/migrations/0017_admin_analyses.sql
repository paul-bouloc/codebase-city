-- Whether an analysis counts in its launcher's quota. An admin's retry
-- does not, though its cost still counts in the site's cap: it takes the
-- processor like any other.
ALTER TABLE analyses ADD COLUMN charged BOOLEAN NOT NULL DEFAULT true;

-- Who cancelled an analysis: its launcher, or an admin (a block included).
-- Unknown for the analyses cancelled before it was kept.
ALTER TABLE analyses
    ADD COLUMN cancelled_by TEXT CHECK (cancelled_by IN ('launcher', 'admin')),
    ADD CHECK (cancelled_by IS NULL OR state = 'cancelled');

-- The analysis an admin's retry of this failed one queued or joined: a
-- failure is retried once.
ALTER TABLE analyses
    ADD COLUMN retried_as BIGINT REFERENCES analyses ON DELETE SET NULL,
    ADD CHECK (retried_as IS NULL OR state = 'failed');

CREATE OR REPLACE FUNCTION user_usage(user_id BIGINT, days INTEGER)
RETURNS TABLE (today INTEGER, total BIGINT, cpu_ms BIGINT)
LANGUAGE sql STABLE AS $$
    SELECT
        COALESCE(sum(cost) FILTER (
            WHERE charged AND queued_at >= usage_start(user_id, now())
        ), 0)::int,
        count(*) FILTER (WHERE queued_at >= now() - days * interval '1 day'),
        COALESCE(sum(analyses.cpu_ms) FILTER (WHERE queued_at >= now() - days * interval '1 day'), 0)::bigint
    FROM analyses
    WHERE requested_by = user_id
      AND queued_at >= LEAST(date_trunc('day', now(), 'UTC'), now() - days * interval '1 day')
$$;
