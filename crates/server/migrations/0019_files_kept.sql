-- The files of the city an analysis's last run read, for the admin's list:
-- nothing rather than an error for a value that is not a count. Nested
-- cases, so each test runs only once the one before it held.
CREATE FUNCTION files_kept(report JSONB) RETURNS INTEGER
LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE WHEN jsonb_typeof(report -> 'files' -> 'kept') = 'number' THEN
        CASE WHEN (report -> 'files' ->> 'kept')::numeric BETWEEN 0 AND 2147483647
              AND (report -> 'files' ->> 'kept')::numeric % 1 = 0
        THEN (report -> 'files' ->> 'kept')::int END
    END
$$;
