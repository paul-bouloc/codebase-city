-- What an analysis that measured its repository at `units` takes, as soon as
-- it knows: its launcher pays at most what is left of the quota of the day it
-- was launched, reservation included, and at least the reservation, so the
-- quota falls to 0, never below. An admin's launch counts whole, for the
-- site's cap; a tool's costs nothing. The same once the run ends.
CREATE FUNCTION charged_cost(analysis analyses, units INTEGER) RETURNS INTEGER
LANGUAGE sql STABLE AS $$
    SELECT CASE
        WHEN NOT analysis.charged THEN units
        WHEN analysis.requested_by IS NULL THEN 0
        ELSE LEAST(units, GREATEST(1, quota_limit(analysis.requested_by) - (
            SELECT COALESCE(sum(others.cost), 0)
            FROM analyses AS others
            WHERE others.requested_by = analysis.requested_by
              AND others.charged
              AND others.id <> analysis.id
              AND others.queued_at >= usage_start(analysis.requested_by, analysis.queued_at)
              AND others.queued_at < date_trunc('day', analysis.queued_at, 'UTC')
                  + interval '1 day'
        )))::int
    END
$$;
