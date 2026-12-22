-- How the gallery shows a city: its rank among the featured ones, from 1,
-- with no gap; hidden from it, though its link still opens; and when someone
-- last opened it. The ranks are checked at the end of a transaction, so an
-- order is rewritten in one go.
ALTER TABLE repos
    ADD COLUMN featured_rank INTEGER CHECK (featured_rank >= 1),
    ADD COLUMN hidden BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN last_viewed_at TIMESTAMPTZ,
    ADD CONSTRAINT repos_featured_rank UNIQUE (featured_rank) DEFERRABLE INITIALLY DEFERRED;

-- How many people opened a city each UTC day, counted once per visitor and
-- day without knowing who they are: nothing else is kept of a visit. Days
-- past the last 30 are removed as new ones come.
CREATE TABLE repo_views (
    repo_id BIGINT NOT NULL REFERENCES repos ON DELETE CASCADE,
    day     DATE NOT NULL,
    views   INTEGER NOT NULL CHECK (views > 0),
    PRIMARY KEY (repo_id, day)
);
