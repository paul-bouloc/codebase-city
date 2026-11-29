-- The social preview of each result, as PNG, drawn when it is stored, and
-- the numbers its page quotes, read once from the result so a page never
-- reads the city itself. Both are missing for results stored before; the
-- preview, also when drawing it failed: it is drawn again when asked for.
ALTER TABLE results
    ADD COLUMN preview BYTEA,
    ADD COLUMN file_count BIGINT,
    ADD COLUMN island_count BIGINT,
    ADD COLUMN layer_count BIGINT;

-- PNG is already compressed.
ALTER TABLE results ALTER COLUMN preview SET STORAGE EXTERNAL;
