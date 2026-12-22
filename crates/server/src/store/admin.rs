//! What the admin reads beside the audit log.

use sqlx::PgPool;

/// The numbers of the admin's navigation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Counts {
    pub users: i64,
    pub building: i64,
    /// Repositories with a stored city.
    pub cities: i64,
}

pub async fn counts(pool: &PgPool) -> Result<Counts, sqlx::Error> {
    sqlx::query_as!(
        Counts,
        r#"
        SELECT (SELECT count(*) FROM users) AS "users!",
               (SELECT count(*) FROM analyses WHERE state = 'building') AS "building!",
               (SELECT count(DISTINCT repo_id) FROM results) AS "cities!"
        "#,
    )
    .fetch_one(pool)
    .await
}
