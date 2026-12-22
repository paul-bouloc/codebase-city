//! The views of each city: a count per UTC day, for the last 30 days, and
//! when it was last opened. Who opened it is never written (see
//! [`crate::views`]).

use sqlx::PgPool;

use crate::github::RepoName;

/// Days of views kept, today included.
pub const KEPT_DAYS: i32 = 30;

/// Counts one view of `repo` today, and forgets its days past the last
/// [`KEPT_DAYS`]. A repository the database does not know counts nothing.
pub async fn count(pool: &PgPool, repo: &RepoName) -> Result<(), sqlx::Error> {
    sqlx::query!(
        r#"
        WITH repo AS (
            UPDATE repos SET last_viewed_at = now()
            WHERE lower(owner) = lower($1) AND lower(name) = lower($2)
            RETURNING id
        ), old AS (
            DELETE FROM repo_views
            WHERE repo_id IN (SELECT id FROM repo)
              AND day <= (now() AT TIME ZONE 'UTC')::date - $3::int
        )
        INSERT INTO repo_views (repo_id, day, views)
        SELECT id, (now() AT TIME ZONE 'UTC')::date, 1 FROM repo
        ON CONFLICT (repo_id, day) DO UPDATE SET views = repo_views.views + 1
        "#,
        repo.owner(),
        repo.name(),
        KEPT_DAYS,
    )
    .execute(pool)
    .await
    .map(|_| ())
}
