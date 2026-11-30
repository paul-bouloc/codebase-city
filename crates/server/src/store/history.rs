//! The analyses a user launched, as their account page lists them. An
//! analysis stays in its launcher's history for [`KEPT_DAYS`]; after that it
//! is detached from them, as when an account is deleted, and its city stays.

use std::time::Duration;

use sqlx::PgPool;
use tokio::time::MissedTickBehavior;

use super::audit;

/// Days an analysis stays in its launcher's history, as 24-hour days: the
/// database's time zone never moves the limit.
pub const KEPT_DAYS: i32 = 90;
/// Analyses a page of history holds.
pub const PAGE_SIZE: usize = 10;

/// One analysis, as its launcher sees it in their history.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    pub id: i64,
    pub owner: String,
    pub name: String,
    /// RFC 3339, UTC.
    pub queued_at: String,
    pub state: String,
    /// 1 reserved while it waits or runs, its final cost once done, 0 once
    /// failed or cancelled, or when an admin launched it for them.
    pub cost: i32,
    /// An admin launched it for them, at no cost to them.
    pub free: bool,
}

/// A page of a user's history, newest first.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Page {
    /// Analyses in the whole history, not only this page.
    pub total: i64,
    /// Units the analyses launched this calendar month (UTC) cost.
    pub used_this_month: i64,
    pub entries: Vec<Entry>,
    /// What to ask for the next page; none after the last.
    pub next: Option<i64>,
}

/// The page of `user_id`'s history after the analysis `before`, or the
/// first page. Ids grow with launches, so a page asked after an analysis is
/// launched neither repeats nor skips one.
pub async fn page(pool: &PgPool, user_id: i64, before: Option<i64>) -> Result<Page, sqlx::Error> {
    // One snapshot: the counts agree with the rows.
    let mut tx = pool.begin().await?;
    sqlx::query!("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        .execute(&mut *tx)
        .await?;
    let summary = sqlx::query!(
        r#"
        SELECT
            count(*) AS "total!",
            COALESCE(
                sum(cost) FILTER (
                    WHERE charged AND queued_at >= date_trunc('month', now(), 'UTC')
                ),
                0
            )::bigint AS "used_this_month!"
        FROM analyses
        WHERE requested_by = $1 AND queued_at >= now() - $2::int * interval '24 hours'
        "#,
        user_id,
        KEPT_DAYS,
    )
    .fetch_one(&mut *tx)
    .await?;
    let mut entries = sqlx::query_as!(
        Entry,
        r#"
        SELECT analyses.id, repos.owner, repos.name, analyses.state,
               CASE WHEN analyses.charged THEN analyses.cost ELSE 0 END AS "cost!",
               NOT analyses.charged AS "free!",
               to_char(analyses.queued_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
                   AS "queued_at!"
        FROM analyses JOIN repos ON repos.id = analyses.repo_id
        WHERE analyses.requested_by = $1
          AND analyses.queued_at >= now() - $2::int * interval '24 hours'
          AND ($3::bigint IS NULL OR analyses.id < $3)
        ORDER BY analyses.id DESC
        LIMIT $4
        "#,
        user_id,
        KEPT_DAYS,
        before,
        // One more tells whether a next page exists.
        i64::try_from(PAGE_SIZE + 1).unwrap_or(i64::MAX),
    )
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    let next = if entries.len() > PAGE_SIZE {
        entries.truncate(PAGE_SIZE);
        entries.last().map(|entry| entry.id)
    } else {
        None
    };
    Ok(Page {
        total: summary.total,
        used_this_month: summary.used_this_month,
        entries,
        next,
    })
}

/// Detaches from their launchers the analyses launched more than
/// [`KEPT_DAYS`] ago, once ended: one waiting or running still counts as
/// their one under way. How many were detached.
pub async fn forget_old(pool: &PgPool) -> Result<u64, sqlx::Error> {
    sqlx::query!(
        r#"
        UPDATE analyses SET requested_by = NULL
        WHERE requested_by IS NOT NULL
          AND queued_at < now() - $1::int * interval '24 hours'
          AND state NOT IN ('queued', 'building')
        "#,
        KEPT_DAYS,
    )
    .execute(pool)
    .await
    .map(|done| done.rows_affected())
}

/// Forgets old history and old audit lines now, then every `every`, for as
/// long as the server runs.
pub async fn keep_forgetting(pool: PgPool, every: Duration) {
    let mut tick = tokio::time::interval(every);
    tick.set_missed_tick_behavior(MissedTickBehavior::Delay);
    loop {
        tick.tick().await;
        match forget_old(&pool).await {
            Ok(0) => {}
            Ok(forgotten) => tracing::info!(forgotten, "old history forgotten"),
            Err(error) => tracing::warn!(%error, "could not forget old history"),
        }
        match audit::forget_old(&pool).await {
            Ok(0) => {}
            Ok(forgotten) => tracing::info!(forgotten, "old audit lines forgotten"),
            Err(error) => tracing::warn!(%error, "could not forget old audit lines"),
        }
    }
}
