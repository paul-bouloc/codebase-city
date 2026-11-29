-- Every change made from the admin, and a few made by the system, kept a
-- year. Logins are copied, so a line still reads after a rename; when an
-- account is deleted, its logins become "deleted user" and the notes about
-- it are erased before the row of `users` goes.
CREATE TABLE audit_log (
    id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    at          TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    -- Who did it; both NULL for the system.
    actor_id    BIGINT REFERENCES users ON DELETE SET NULL,
    actor_login TEXT,
    -- What was done, as a stable code the admin names.
    action      TEXT NOT NULL CHECK (action <> ''),
    -- What it was done to, unless it is a user: a repository and commit,
    -- a setting, the site.
    target      TEXT,
    -- The user it concerns: the target, or the launcher of an analysis.
    user_id     BIGINT REFERENCES users ON DELETE SET NULL,
    user_login  TEXT,
    -- What it was, and what it became, as shown.
    before      TEXT,
    after       TEXT,
    -- More about the change, kept as long as the line ("limit 3").
    detail      TEXT,
    -- What the admin wrote about the user (the reason of a block),
    -- erased with their account.
    note        TEXT,
    CHECK (actor_id IS NULL OR actor_login IS NOT NULL),
    CHECK (target IS NOT NULL OR user_login IS NOT NULL)
);

CREATE INDEX audit_log_at ON audit_log (at DESC, id DESC);
CREATE INDEX audit_log_actor ON audit_log (actor_id) WHERE actor_id IS NOT NULL;
CREATE INDEX audit_log_user ON audit_log (user_id) WHERE user_id IS NOT NULL;
