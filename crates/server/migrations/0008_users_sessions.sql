-- People signed in with GitHub: who they are, and nothing else. No e-mail,
-- no GitHub token.
CREATE TABLE users (
    id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    -- GitHub's numeric id: a login can be renamed, then taken by someone else.
    github_id    BIGINT NOT NULL UNIQUE CHECK (github_id > 0),
    login        TEXT NOT NULL,
    avatar_url   TEXT,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- Updated at sign-in, then at most once a day.
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One row per signed-in browser. The cookie holds a random token; only its
-- SHA-256 is stored, so the table alone opens no session.
CREATE TABLE sessions (
    id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    token_hash   BYTEA NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
    user_id      BIGINT NOT NULL REFERENCES users ON DELETE CASCADE,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- Pushed back to 30 days from use, at most once a day.
    expires_at   TIMESTAMPTZ NOT NULL,
    refreshed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX sessions_user ON sessions (user_id);
CREATE INDEX sessions_expiry ON sessions (expires_at);
