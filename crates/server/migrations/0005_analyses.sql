-- Every build asked for: the queue while it waits or runs, then its history.
-- A repository now gets its row with its first analysis, before any result.
CREATE TABLE analyses (
    id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    repo_id          BIGINT NOT NULL REFERENCES repos ON DELETE CASCADE,
    sha              TEXT NOT NULL CHECK (sha ~ '^[0-9a-f]{40}$'),
    committed_at     TIMESTAMPTZ NOT NULL,
    -- The analyzer of the instance that queued it, then of the one that ran
    -- it: an instance never takes an analysis asked of a newer analyzer.
    analyzer_version TEXT NOT NULL
        CHECK (analyzer_version ~ '^[0-9]{1,9}(\.[0-9]{1,9}){0,3}$'),
    state            TEXT NOT NULL DEFAULT 'queued'
        CHECK (state IN ('queued', 'building', 'done', 'failed', 'cancelled')),
    stage            TEXT CHECK (stage IN ('downloading', 'analyzing', 'storing')),
    -- A stable code; the web app picks the message.
    error            TEXT,
    -- Each run counts one, so a repository that brings the server down is
    -- not retried forever.
    attempts         INTEGER NOT NULL DEFAULT 0,
    queued_at        TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    started_at       TIMESTAMPTZ,
    -- Refreshed while it runs; a building analysis gone silent is queued again.
    heartbeat_at     TIMESTAMPTZ,
    finished_at      TIMESTAMPTZ,
    CHECK ((state = 'failed') = (error IS NOT NULL)),
    CHECK ((state = 'building') = (stage IS NOT NULL AND heartbeat_at IS NOT NULL))
);

-- One analysis of a commit at a time: later requests join it.
CREATE UNIQUE INDEX analyses_active ON analyses (repo_id, sha)
    WHERE state IN ('queued', 'building');
CREATE INDEX analyses_queue ON analyses (queued_at, id) WHERE state = 'queued';
CREATE INDEX analyses_building ON analyses (heartbeat_at) WHERE state = 'building';

-- How many analyses one server runs at once.
INSERT INTO settings (key, value) VALUES ('analyses_parallel', '2');
