//! The users as the admin sees them: who they are, what they used, and what
//! the admin can change about them. Each change is written with its line
//! of the audit log, in one transaction.

use sqlx::{PgConnection, PgPool};

use super::audit::{self, Change, Person, contains};

/// Rows a page holds.
pub const PAGE_SIZE: i64 = 25;
/// Days the usage and the history look back.
pub const HISTORY_DAYS: i32 = 90;
/// Highest quota the admin can give.
pub const MAX_QUOTA: i32 = 200;
/// Longest reason for a block, in characters.
pub const MAX_REASON_CHARS: usize = 500;

/// Codes of the actions on users, in the audit log.
pub mod action {
    pub const USER_BLOCKED: &str = "user_blocked";
    pub const USER_UNBLOCKED: &str = "user_unblocked";
    pub const USAGE_RESET: &str = "usage_reset";
    pub const QUOTA_CHANGED: &str = "quota_changed";
}

/// Which users to list, by their status.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Status {
    All,
    Active,
    Blocked,
}

/// The column a list is sorted by.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Sort {
    Login,
    SignedUp,
    LastSeen,
    Today,
    Total,
    Cpu,
    Quota,
    Status,
}

impl Sort {
    pub fn parse(code: &str) -> Option<Self> {
        Some(match code {
            "login" => Self::Login,
            "signedUp" => Self::SignedUp,
            "lastSeen" => Self::LastSeen,
            "today" => Self::Today,
            "total" => Self::Total,
            "cpu" => Self::Cpu,
            "quota" => Self::Quota,
            "status" => Self::Status,
            _ => return None,
        })
    }

    /// Whether sorting reads what users launched, not only their row.
    fn needs_usage(self) -> bool {
        matches!(self, Self::Today | Self::Total | Self::Cpu | Self::Quota)
    }

    fn code(self) -> &'static str {
        match self {
            Self::Login => "login",
            Self::SignedUp => "signedUp",
            Self::LastSeen => "lastSeen",
            Self::Today => "today",
            Self::Total => "total",
            Self::Cpu => "cpu",
            Self::Quota => "quota",
            Self::Status => "status",
        }
    }
}

/// Which page of users to list.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Filter {
    /// Part of the login, any case.
    pub search: Option<String>,
    pub status: Status,
    pub sort: Sort,
    pub descending: bool,
    /// From 1.
    pub page: i64,
}

/// A user and their use of the site.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Row {
    pub id: i64,
    pub github_id: i64,
    pub login: String,
    pub avatar_url: Option<String>,
    /// RFC 3339, UTC.
    pub signed_up_at: String,
    /// RFC 3339, UTC.
    pub last_seen_at: String,
    /// Units of today's quota used.
    pub today: i32,
    /// Today's quota, theirs or the default.
    pub limit: i32,
    /// Their own quota; `None` takes the setting.
    pub custom_quota: Option<i32>,
    /// Analyses launched over [`HISTORY_DAYS`].
    pub total: i64,
    /// Processor time of those analyses, in milliseconds.
    pub cpu_ms: i64,
    pub blocked: bool,
}

/// A page of users.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Page {
    /// Users that match the filter, on every page.
    pub total: i64,
    /// The page given, from 1: the last one when asked for one past it.
    pub page: i64,
    pub rows: Vec<Row>,
}

/// The page of users that match `filter`.
pub async fn list(pool: &PgPool, filter: &Filter) -> Result<Page, sqlx::Error> {
    let search = filter
        .search
        .as_deref()
        .map(str::trim)
        .filter(|search| !search.is_empty())
        .map(contains);
    let blocked = match filter.status {
        Status::All => None,
        Status::Active => Some(false),
        Status::Blocked => Some(true),
    };
    // One snapshot: the total agrees with the rows.
    let mut tx = pool.begin().await?;
    sqlx::query!("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        .execute(&mut *tx)
        .await?;
    let total = sqlx::query_scalar!(
        r#"
        SELECT count(*) AS "total!" FROM users
        WHERE ($1::text IS NULL OR login ILIKE $1)
          AND ($2::bool IS NULL OR (blocked_at IS NOT NULL) = $2)
        "#,
        search,
        blocked,
    )
    .fetch_one(&mut *tx)
    .await?;
    let last = ((total + PAGE_SIZE - 1) / PAGE_SIZE).max(1);
    let page = filter.page.clamp(1, last);
    let rows = sqlx::query_as!(
        Row,
        r#"
        WITH filtered AS (
            SELECT users.* FROM users
            WHERE ($1::text IS NULL OR users.login ILIKE $1)
              AND ($2::bool IS NULL OR (users.blocked_at IS NOT NULL) = $2)
        ),
        -- Sorted by a column of `users`: the page is picked first, and only
        -- its users are counted.
        paged AS (
            SELECT id FROM filtered
            WHERE NOT $8
            ORDER BY
                CASE WHEN $5 THEN CASE $4::text
                    WHEN 'signedUp' THEN extract(epoch FROM created_at)
                    WHEN 'lastSeen' THEN extract(epoch FROM last_seen_at)
                    WHEN 'status' THEN CASE WHEN blocked_at IS NULL THEN 0 ELSE 1 END
                END END DESC NULLS LAST,
                CASE WHEN NOT $5 THEN CASE $4::text
                    WHEN 'signedUp' THEN extract(epoch FROM created_at)
                    WHEN 'lastSeen' THEN extract(epoch FROM last_seen_at)
                    WHEN 'status' THEN CASE WHEN blocked_at IS NULL THEN 0 ELSE 1 END
                END END ASC NULLS LAST,
                CASE WHEN $4 = 'login' AND $5 THEN lower(login) END DESC,
                CASE WHEN $4 = 'login' AND NOT $5 THEN lower(login) END ASC,
                lower(login), id
            LIMIT $6 OFFSET $7
        ),
        listed AS (
            SELECT
                users.id, users.github_id, users.login, users.avatar_url,
                users.created_at, users.last_seen_at, users.daily_quota,
                users.blocked_at IS NOT NULL AS blocked,
                quota_limit(users.id) AS "limit",
                (
                    SELECT COALESCE(sum(cost), 0) FROM analyses
                    WHERE requested_by = users.id
                      AND queued_at >= usage_start(users.id, now())
                )::int AS today,
                usage.total, usage.cpu_ms
            FROM filtered AS users
            CROSS JOIN LATERAL (
                SELECT count(*) AS total, COALESCE(sum(cpu_ms), 0)::bigint AS cpu_ms
                FROM analyses
                WHERE requested_by = users.id
                  AND queued_at >= now() - $3::int * interval '1 day'
            ) AS usage
            WHERE $8 OR users.id IN (SELECT id FROM paged)
        ),
        keyed AS (
            SELECT listed.*,
                CASE $4::text
                    WHEN 'signedUp' THEN extract(epoch FROM created_at)
                    WHEN 'lastSeen' THEN extract(epoch FROM last_seen_at)
                    WHEN 'today' THEN today
                    WHEN 'total' THEN total
                    WHEN 'cpu' THEN cpu_ms
                    WHEN 'quota' THEN "limit"
                    WHEN 'status' THEN CASE WHEN blocked THEN 1 ELSE 0 END
                END AS number
            FROM listed
        )
        SELECT
            id AS "id!", github_id AS "github_id!", login AS "login!", avatar_url,
            to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "signed_up_at!",
            to_char(last_seen_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "last_seen_at!",
            today AS "today!", "limit" AS "limit!", daily_quota AS custom_quota,
            total AS "total!", cpu_ms AS "cpu_ms!", blocked AS "blocked!"
        FROM keyed
        ORDER BY
            CASE WHEN $5 THEN number END DESC NULLS LAST,
            CASE WHEN NOT $5 THEN number END ASC NULLS LAST,
            CASE WHEN $4 = 'login' AND $5 THEN lower(login) END DESC,
            CASE WHEN $4 = 'login' AND NOT $5 THEN lower(login) END ASC,
            lower(login), id
        -- Already paged when sorted by a column of `users`.
        LIMIT $6 OFFSET CASE WHEN $8 THEN $7 ELSE 0 END
        "#,
        search,
        blocked,
        HISTORY_DAYS,
        filter.sort.code(),
        filter.descending,
        PAGE_SIZE,
        (page - 1) * PAGE_SIZE,
        filter.sort.needs_usage(),
    )
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Page { total, page, rows })
}

/// A user, with what the admin's page about them shows beside their row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Detail {
    pub row: Row,
    /// The quota of the settings, which a user without their own takes.
    pub default_quota: i32,
    /// Set while blocked.
    pub block: Option<Block>,
}

/// Who blocked a user, when, and why, as the audit log keeps it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Block {
    /// RFC 3339, UTC.
    pub at: String,
    /// `None` when the log no longer has the line (kept a year).
    pub by: Option<String>,
    pub reason: Option<String>,
}

/// The user an address names: by login first, the one seen last when
/// several hold it; else by GitHub id, for a number.
pub async fn find(pool: &PgPool, key: &str) -> Result<Option<i64>, sqlx::Error> {
    let github_id = key.parse::<i64>().ok();
    sqlx::query_scalar!(
        r#"
        SELECT id FROM users
        WHERE lower(login) = lower($1) OR github_id = $2
        ORDER BY lower(login) = lower($1) DESC, last_seen_at DESC, id DESC
        LIMIT 1
        "#,
        key,
        github_id,
    )
    .fetch_optional(pool)
    .await
}

/// A user's page, or nothing for an unknown id.
pub async fn detail(
    executor: &mut PgConnection,
    user_id: i64,
) -> Result<Option<Detail>, sqlx::Error> {
    let row = sqlx::query!(
        r#"
        SELECT
            users.id, users.github_id, users.login, users.avatar_url, users.daily_quota,
            to_char(users.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "signed_up_at!",
            to_char(users.last_seen_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "last_seen_at!",
            to_char(users.blocked_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS blocked_at,
            quota_limit(users.id) AS "limit!",
            (
                SELECT COALESCE(sum(cost), 0) FROM analyses
                WHERE requested_by = users.id
                  AND queued_at >= usage_start(users.id, now())
            )::int AS "today!",
            (
                SELECT count(*) FROM analyses
                WHERE requested_by = users.id
                  AND queued_at >= now() - $2::int * interval '1 day'
            ) AS "total!",
            (
                SELECT COALESCE(sum(cpu_ms), 0) FROM analyses
                WHERE requested_by = users.id
                  AND queued_at >= now() - $2::int * interval '1 day'
            )::bigint AS "cpu_ms!",
            COALESCE((
                SELECT GREATEST(1, LEAST(floor(value::numeric), $3::int))::int
                FROM settings
                WHERE key = 'quota_per_user_day' AND jsonb_typeof(value) = 'number'
            ), 10) AS "default_quota!",
            blocking.actor_login AS "blocked_by?",
            blocking.note AS "reason?"
        FROM users
        LEFT JOIN LATERAL (
            SELECT actor_login, note FROM audit_log
            WHERE audit_log.user_id = users.id AND action = $4
              AND users.blocked_at IS NOT NULL
            ORDER BY at DESC, id DESC
            LIMIT 1
        ) AS blocking ON true
        WHERE users.id = $1
        "#,
        user_id,
        HISTORY_DAYS,
        MAX_QUOTA,
        action::USER_BLOCKED,
    )
    .fetch_optional(executor)
    .await?;
    Ok(row.map(|row| Detail {
        row: Row {
            id: row.id,
            github_id: row.github_id,
            login: row.login,
            avatar_url: row.avatar_url,
            signed_up_at: row.signed_up_at,
            last_seen_at: row.last_seen_at,
            today: row.today,
            limit: row.limit,
            custom_quota: row.daily_quota,
            total: row.total,
            cpu_ms: row.cpu_ms,
            blocked: row.blocked_at.is_some(),
        },
        block: row.blocked_at.map(|at| Block {
            at,
            by: row.blocked_by,
            reason: row.reason,
        }),
        default_quota: row.default_quota,
    }))
}

/// One analysis a user launched.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Launched {
    pub id: i64,
    pub owner: String,
    pub name: String,
    pub sha: String,
    /// When it was asked for, RFC 3339, UTC.
    pub queued_at: String,
    pub state: String,
    /// Its failure code.
    pub error: Option<String>,
    /// From its start to its end, once both are known.
    pub duration_ms: Option<i64>,
    pub cost: i32,
}

/// A page of a user's analyses, newest first.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct History {
    pub total: i64,
    pub page: i64,
    pub analyses: Vec<Launched>,
}

/// The analyses a user launched over [`HISTORY_DAYS`], a page of them.
pub async fn history(pool: &PgPool, user_id: i64, page: i64) -> Result<History, sqlx::Error> {
    let mut tx = pool.begin().await?;
    sqlx::query!("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        .execute(&mut *tx)
        .await?;
    let total = sqlx::query_scalar!(
        r#"
        SELECT count(*) AS "total!" FROM analyses
        WHERE requested_by = $1 AND queued_at >= now() - $2::int * interval '1 day'
        "#,
        user_id,
        HISTORY_DAYS,
    )
    .fetch_one(&mut *tx)
    .await?;
    let last = ((total + PAGE_SIZE - 1) / PAGE_SIZE).max(1);
    let page = page.clamp(1, last);
    let analyses = sqlx::query_as!(
        Launched,
        r#"
        SELECT
            analyses.id, repos.owner, repos.name, analyses.sha, analyses.state,
            analyses.error, analyses.cost,
            to_char(analyses.queued_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "queued_at!",
            (extract(epoch FROM analyses.finished_at - analyses.started_at) * 1000)::bigint
                AS duration_ms
        FROM analyses JOIN repos ON repos.id = analyses.repo_id
        WHERE analyses.requested_by = $1
          AND analyses.queued_at >= now() - $2::int * interval '1 day'
        ORDER BY analyses.queued_at DESC, analyses.id DESC
        LIMIT $3 OFFSET $4
        "#,
        user_id,
        HISTORY_DAYS,
        PAGE_SIZE,
        (page - 1) * PAGE_SIZE,
    )
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(History {
        total,
        page,
        analyses,
    })
}

/// What an action did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Done {
    /// The user is gone.
    Unknown,
    /// Nothing to change: nothing written.
    Unchanged(Detail),
    /// Changed and logged; for a block, with the queued analyses cancelled.
    Changed { detail: Detail, cancelled: u64 },
}

/// The user, locked until the transaction ends: an analysis they launch
/// meanwhile waits, then sees the change.
async fn lock(conn: &mut PgConnection, user_id: i64) -> Result<Option<Detail>, sqlx::Error> {
    let found = sqlx::query_scalar!("SELECT id FROM users WHERE id = $1 FOR UPDATE", user_id)
        .fetch_optional(&mut *conn)
        .await?;
    match found {
        Some(_) => detail(conn, user_id).await,
        None => Ok(None),
    }
}

/// Blocks a user: their queued analyses are cancelled and given back,
/// except those someone else joined, who waits for them. One running ends.
/// `reason` is checked by the caller.
pub async fn block(
    pool: &PgPool,
    actor: Person<'_>,
    user_id: i64,
    reason: &str,
) -> Result<Done, sqlx::Error> {
    let mut tx = pool.begin().await?;
    let Some(before) = lock(&mut tx, user_id).await? else {
        return Ok(Done::Unknown);
    };
    if before.row.blocked {
        return Ok(Done::Unchanged(before));
    }
    sqlx::query!("UPDATE users SET blocked_at = now() WHERE id = $1", user_id)
        .execute(&mut *tx)
        .await?;
    let cancelled = sqlx::query!(
        r#"
        UPDATE analyses SET state = 'cancelled', finished_at = clock_timestamp(), cost = 0
        WHERE requested_by = $1 AND state = 'queued' AND NOT joined
        "#,
        user_id,
    )
    .execute(&mut *tx)
    .await?
    .rows_affected();
    let detail = match cancelled {
        0 => None,
        1 => Some("1 queued analysis cancelled".to_owned()),
        n => Some(format!("{n} queued analyses cancelled")),
    };
    audit::record(
        &mut tx,
        &Change {
            actor: Some(actor),
            action: action::USER_BLOCKED,
            target: Some(&before.row.login),
            user: Some(Person {
                id: user_id,
                login: &before.row.login,
            }),
            before: Some("active"),
            after: Some("blocked"),
            detail: detail.as_deref(),
            note: Some(reason),
        },
    )
    .await?;
    let after = detail_in(&mut tx, user_id).await?;
    tx.commit().await?;
    Ok(Done::Changed {
        detail: after,
        cancelled,
    })
}

/// Lets a blocked user launch analyses again.
pub async fn unblock(pool: &PgPool, actor: Person<'_>, user_id: i64) -> Result<Done, sqlx::Error> {
    let mut tx = pool.begin().await?;
    let Some(before) = lock(&mut tx, user_id).await? else {
        return Ok(Done::Unknown);
    };
    if !before.row.blocked {
        return Ok(Done::Unchanged(before));
    }
    sqlx::query!("UPDATE users SET blocked_at = NULL WHERE id = $1", user_id)
        .execute(&mut *tx)
        .await?;
    log(
        &mut tx,
        actor,
        &before,
        action::USER_UNBLOCKED,
        "blocked",
        "active",
    )
    .await?;
    let after = detail_in(&mut tx, user_id).await?;
    tx.commit().await?;
    Ok(Done::Changed {
        detail: after,
        cancelled: 0,
    })
}

/// Gives a user today's quota back. The site's cap still counts what they
/// launched.
pub async fn reset_usage(
    pool: &PgPool,
    actor: Person<'_>,
    user_id: i64,
) -> Result<Done, sqlx::Error> {
    let mut tx = pool.begin().await?;
    let Some(before) = lock(&mut tx, user_id).await? else {
        return Ok(Done::Unknown);
    };
    if before.row.today == 0 {
        return Ok(Done::Unchanged(before));
    }
    sqlx::query!(
        "UPDATE users SET usage_reset_at = clock_timestamp() WHERE id = $1",
        user_id
    )
    .execute(&mut *tx)
    .await?;
    let used = before.row.today.to_string();
    log(&mut tx, actor, &before, action::USAGE_RESET, &used, "0").await?;
    let after = detail_in(&mut tx, user_id).await?;
    tx.commit().await?;
    Ok(Done::Changed {
        detail: after,
        cancelled: 0,
    })
}

/// Gives a user their own quota, or the default for `None`. The quota is
/// checked by the caller, from 0 to [`MAX_QUOTA`].
pub async fn set_quota(
    pool: &PgPool,
    actor: Person<'_>,
    user_id: i64,
    quota: Option<i32>,
) -> Result<Done, sqlx::Error> {
    let mut tx = pool.begin().await?;
    let Some(before) = lock(&mut tx, user_id).await? else {
        return Ok(Done::Unknown);
    };
    if before.row.custom_quota == quota {
        return Ok(Done::Unchanged(before));
    }
    sqlx::query!(
        "UPDATE users SET daily_quota = $2 WHERE id = $1",
        user_id,
        quota
    )
    .execute(&mut *tx)
    .await?;
    let was = quota_label(before.row.custom_quota, before.default_quota);
    let now = quota_label(quota, before.default_quota);
    log(&mut tx, actor, &before, action::QUOTA_CHANGED, &was, &now).await?;
    let after = detail_in(&mut tx, user_id).await?;
    tx.commit().await?;
    Ok(Done::Changed {
        detail: after,
        cancelled: 0,
    })
}

/// "default (10)" or "custom (25)", as the admin's table says it.
fn quota_label(custom: Option<i32>, default: i32) -> String {
    match custom {
        Some(quota) => format!("custom ({quota})"),
        None => format!("default ({default})"),
    }
}

async fn log(
    conn: &mut PgConnection,
    actor: Person<'_>,
    user: &Detail,
    action: &str,
    before: &str,
    after: &str,
) -> Result<(), sqlx::Error> {
    audit::record(
        conn,
        &Change {
            actor: Some(actor),
            action,
            target: Some(&user.row.login),
            user: Some(Person {
                id: user.row.id,
                login: &user.row.login,
            }),
            before: Some(before),
            after: Some(after),
            ..Change::default()
        },
    )
    .await
}

/// The page of a user locked in this transaction: they cannot be gone.
async fn detail_in(conn: &mut PgConnection, user_id: i64) -> Result<Detail, sqlx::Error> {
    detail(conn, user_id).await?.ok_or(sqlx::Error::RowNotFound)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_sort_reads_back_from_its_code() {
        for sort in [
            Sort::Login,
            Sort::SignedUp,
            Sort::LastSeen,
            Sort::Today,
            Sort::Total,
            Sort::Cpu,
            Sort::Quota,
            Sort::Status,
        ] {
            assert_eq!(Sort::parse(sort.code()), Some(sort));
        }
        assert_eq!(Sort::parse("avatar"), None);
    }

    #[test]
    fn a_quota_is_named_as_the_table_names_it() {
        assert_eq!(quota_label(None, 10), "default (10)");
        assert_eq!(quota_label(Some(25), 10), "custom (25)");
        assert_eq!(quota_label(Some(0), 10), "custom (0)");
    }
}
