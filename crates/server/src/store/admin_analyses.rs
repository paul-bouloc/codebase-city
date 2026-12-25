//! The analyses as the admin sees them, and what the admin does to them:
//! cancel one under way, retry one that failed. Each action is written with
//! its line of the audit log, in one transaction.

use sqlx::{PgConnection, PgPool};

use super::audit::{self, Change, Person, contains};
use super::results::{self, StoreError};
use crate::github::RepoName;
use crate::queue::AnalysisId;

/// Rows a page holds.
pub const PAGE_SIZE: i64 = 25;

/// Codes of the actions on analyses, in the audit log.
pub mod action {
    pub const ANALYSIS_CANCELLED: &str = "analysis_cancelled";
    pub const ANALYSIS_RETRIED: &str = "analysis_retried";
}

/// The states an analysis can be in, as the list filters them.
pub const STATES: [&str; 5] = ["queued", "building", "done", "failed", "cancelled"];

/// How far back a list looks, by when the analyses were queued.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Period {
    /// Since midnight UTC.
    Today,
    Week,
    Month,
    All,
}

impl Period {
    pub fn parse(code: &str) -> Option<Self> {
        Some(match code {
            "today" => Self::Today,
            "7d" => Self::Week,
            "30d" => Self::Month,
            "all" => Self::All,
            _ => return None,
        })
    }

    fn code(self) -> &'static str {
        match self {
            Self::Today => "today",
            Self::Week => "7d",
            Self::Month => "30d",
            Self::All => "all",
        }
    }
}

/// Which page of analyses to list.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Filter {
    /// Some of [`STATES`]; none matches nothing.
    pub states: Vec<String>,
    pub period: Period,
    /// Part of the launcher's login, any case.
    pub user: Option<String>,
    /// Part of `owner/name`, any case.
    pub repo: Option<String>,
    /// From 1.
    pub page: i64,
}

/// An analysis as a row of the admin's list.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Row {
    pub id: i64,
    pub owner: String,
    pub name: String,
    pub sha: String,
    /// The launcher's login; none for a tool, or once the account is gone.
    pub launcher: Option<String>,
    pub state: String,
    /// `downloading`, `analyzing` or `storing`, while building.
    pub stage: Option<String>,
    pub error: Option<String>,
    /// The limit the failure went over, as it was then.
    pub failure_limit: Option<i64>,
    pub cost: i32,
    pub charged: bool,
    /// `launcher` or `admin`, once cancelled, when known.
    pub cancelled_by: Option<String>,
    /// The analysis an admin's retry of this one queued or joined.
    pub retried_as: Option<i64>,
    /// RFC 3339, UTC.
    pub queued_at: String,
    pub started_at: Option<String>,
    /// From its start to its end, or to now while it builds.
    pub duration_ms: Option<i64>,
    /// Files of its city, once its last run read the commit.
    pub files: Option<i32>,
}

/// A page of analyses.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Page {
    /// Analyses that match the filter, on every page.
    pub total: i64,
    /// The page given, from 1: the last one when asked for one past it.
    pub page: i64,
    pub rows: Vec<Row>,
}

/// `text` trimmed, as a pattern that finds it anywhere; none when empty.
fn pattern(text: Option<&str>) -> Option<String> {
    text.map(str::trim)
        .filter(|text| !text.is_empty())
        .map(contains)
}

/// The page of analyses that match `filter`, newest first.
pub async fn list(pool: &PgPool, filter: &Filter) -> Result<Page, sqlx::Error> {
    let user = pattern(filter.user.as_deref());
    let repo = pattern(filter.repo.as_deref());
    // One snapshot: the total agrees with the rows.
    let mut tx = pool.begin().await?;
    sqlx::query!("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        .execute(&mut *tx)
        .await?;
    let total = sqlx::query_scalar!(
        r#"
        SELECT count(*) AS "total!"
        FROM analyses
        JOIN repos ON repos.id = analyses.repo_id
        LEFT JOIN users ON users.id = analyses.requested_by
        WHERE analyses.state = ANY($1)
          AND analyses.queued_at >= CASE $2::text
              WHEN 'today' THEN date_trunc('day', now(), 'UTC')
              WHEN '7d' THEN now() - interval '7 days'
              WHEN '30d' THEN now() - interval '30 days'
              ELSE '-infinity'::timestamptz
          END
          AND ($3::text IS NULL OR users.login ILIKE $3)
          AND ($4::text IS NULL OR repos.owner || '/' || repos.name ILIKE $4)
        "#,
        &filter.states,
        filter.period.code(),
        user,
        repo,
    )
    .fetch_one(&mut *tx)
    .await?;
    let last = ((total + PAGE_SIZE - 1) / PAGE_SIZE).max(1);
    let page = filter.page.clamp(1, last);
    let rows = sqlx::query_as!(
        Row,
        r#"
        SELECT
            analyses.id AS "id!", repos.owner AS "owner!", repos.name AS "name!",
            analyses.sha AS "sha!", users.login AS "launcher?", analyses.state AS "state!",
            analyses.stage AS "stage?", analyses.error AS "error?",
            analyses.failure_limit AS "failure_limit?", analyses.cost AS "cost!",
            analyses.charged AS "charged!", analyses.cancelled_by AS "cancelled_by?",
            analyses.retried_as AS "retried_as?",
            to_char(analyses.queued_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
                AS "queued_at!",
            to_char(analyses.started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
                AS "started_at?",
            (extract(epoch FROM COALESCE(
                analyses.finished_at,
                CASE WHEN analyses.state = 'building' THEN clock_timestamp() END
            ) - analyses.started_at) * 1000)::bigint AS "duration_ms?",
            files_kept(analyses.report) AS "files?"
        FROM analyses
        JOIN repos ON repos.id = analyses.repo_id
        LEFT JOIN users ON users.id = analyses.requested_by
        WHERE analyses.state = ANY($1)
          AND analyses.queued_at >= CASE $2::text
              WHEN 'today' THEN date_trunc('day', now(), 'UTC')
              WHEN '7d' THEN now() - interval '7 days'
              WHEN '30d' THEN now() - interval '30 days'
              ELSE '-infinity'::timestamptz
          END
          AND ($3::text IS NULL OR users.login ILIKE $3)
          AND ($4::text IS NULL OR repos.owner || '/' || repos.name ILIKE $4)
        ORDER BY analyses.queued_at DESC, analyses.id DESC
        LIMIT $5 OFFSET $6
        "#,
        &filter.states,
        filter.period.code(),
        user,
        repo,
        PAGE_SIZE,
        (page - 1) * PAGE_SIZE,
    )
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Page { total, page, rows })
}

/// The last `count` analyses launched, newest first.
pub async fn latest(conn: &mut PgConnection, count: i64) -> Result<Vec<Row>, sqlx::Error> {
    sqlx::query_as!(
        Row,
        r#"
        SELECT
            analyses.id AS "id!", repos.owner AS "owner!", repos.name AS "name!",
            analyses.sha AS "sha!", users.login AS "launcher?", analyses.state AS "state!",
            analyses.stage AS "stage?", analyses.error AS "error?",
            analyses.failure_limit AS "failure_limit?", analyses.cost AS "cost!",
            analyses.charged AS "charged!", analyses.cancelled_by AS "cancelled_by?",
            analyses.retried_as AS "retried_as?",
            to_char(analyses.queued_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
                AS "queued_at!",
            to_char(analyses.started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
                AS "started_at?",
            (extract(epoch FROM COALESCE(
                analyses.finished_at,
                CASE WHEN analyses.state = 'building' THEN clock_timestamp() END
            ) - analyses.started_at) * 1000)::bigint AS "duration_ms?",
            files_kept(analyses.report) AS "files?"
        FROM analyses
        JOIN repos ON repos.id = analyses.repo_id
        LEFT JOIN users ON users.id = analyses.requested_by
        ORDER BY analyses.queued_at DESC, analyses.id DESC
        LIMIT $1
        "#,
        count,
    )
    .fetch_all(conn)
    .await
}

/// One analysis as a row of the list; none if it does not exist.
pub async fn row(conn: &mut PgConnection, id: AnalysisId) -> Result<Option<Row>, sqlx::Error> {
    sqlx::query_as!(
        Row,
        r#"
        SELECT
            analyses.id AS "id!", repos.owner AS "owner!", repos.name AS "name!",
            analyses.sha AS "sha!", users.login AS "launcher?", analyses.state AS "state!",
            analyses.stage AS "stage?", analyses.error AS "error?",
            analyses.failure_limit AS "failure_limit?", analyses.cost AS "cost!",
            analyses.charged AS "charged!", analyses.cancelled_by AS "cancelled_by?",
            analyses.retried_as AS "retried_as?",
            to_char(analyses.queued_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
                AS "queued_at!",
            to_char(analyses.started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
                AS "started_at?",
            (extract(epoch FROM COALESCE(
                analyses.finished_at,
                CASE WHEN analyses.state = 'building' THEN clock_timestamp() END
            ) - analyses.started_at) * 1000)::bigint AS "duration_ms?",
            files_kept(analyses.report) AS "files?"
        FROM analyses
        JOIN repos ON repos.id = analyses.repo_id
        LEFT JOIN users ON users.id = analyses.requested_by
        WHERE analyses.id = $1
        "#,
        id.0,
    )
    .fetch_optional(conn)
    .await
}

/// One analysis as its detail shows it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Detail {
    pub row: Row,
    /// RFC 3339, UTC.
    pub finished_at: Option<String>,
    /// Time in line: from when it was queued to the start of its last run,
    /// to now while it waits, or to its end if it never started.
    pub queued_ms: Option<i64>,
    /// How its last run went, as JSON; none before it was kept.
    pub report: Option<String>,
    /// Whether its commit has its city by the running analyzer.
    pub city_stored: bool,
}

/// One analysis with how its last run went; none if it does not exist.
pub async fn detail(pool: &PgPool, id: AnalysisId) -> Result<Option<Detail>, sqlx::Error> {
    let mut conn = pool.acquire().await?;
    let Some(row) = row(&mut conn, id).await? else {
        return Ok(None);
    };
    let more = sqlx::query!(
        r#"
        SELECT
            to_char(finished_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
                AS "finished_at?",
            -- Queued again, it keeps the start of the run cut short.
            (extract(epoch FROM CASE
                WHEN state = 'queued' THEN clock_timestamp()
                ELSE COALESCE(started_at, finished_at)
            END - queued_at) * 1000)::bigint AS "queued_ms?",
            report::text AS "report?"
        FROM analyses WHERE id = $1
        "#,
        id.0,
    )
    .fetch_optional(&mut *conn)
    .await?;
    let Some(more) = more else {
        return Ok(None);
    };
    let city_stored = stored(&mut conn, &row).await?;
    Ok(Some(Detail {
        row,
        finished_at: more.finished_at,
        queued_ms: more.queued_ms,
        report: more.report,
        city_stored,
    }))
}

/// What an action on an analysis did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Acted<T> {
    /// No analysis has this id.
    Unknown,
    /// Its state does not allow it any more; the analysis as it is.
    Refused(Box<Row>),
    Done(T),
}

/// The analysis an action is about, locked until its transaction ends.
struct Locked {
    row: Row,
    requested_by: Option<i64>,
}

async fn lock(conn: &mut PgConnection, id: AnalysisId) -> Result<Option<Locked>, sqlx::Error> {
    let requested_by = sqlx::query_scalar!(
        "SELECT requested_by FROM analyses WHERE id = $1 FOR UPDATE",
        id.0,
    )
    .fetch_optional(&mut *conn)
    .await?;
    let Some(requested_by) = requested_by else {
        return Ok(None);
    };
    let row = row(conn, id).await?;
    Ok(row.map(|row| Locked { row, requested_by }))
}

/// `owner/name · 5f1c0de`, as the audit log names an analysis.
fn target(row: &Row) -> String {
    let short = row.sha.get(..7).unwrap_or(&row.sha);
    format!("{}/{} · {short}", row.owner, row.name)
}

/// A state as the audit log writes it.
fn state_label(state: &str) -> &'static str {
    match state {
        "queued" => "Queued",
        "building" => "Building",
        "done" => "Done",
        "failed" => "Failed",
        _ => "Cancelled",
    }
}

/// Cancels an analysis queued or building, and gives its launcher back
/// what it reserved, whoever else joined it. A building one is dropped by
/// its runner at its next sign of life, or at its end, which then stores
/// nothing. The analysis once cancelled.
pub async fn cancel(
    pool: &PgPool,
    actor: Person<'_>,
    id: AnalysisId,
) -> Result<Acted<Row>, sqlx::Error> {
    let mut tx = pool.begin().await?;
    let Some(before) = lock(&mut tx, id).await? else {
        return Ok(Acted::Unknown);
    };
    if !matches!(before.row.state.as_str(), "queued" | "building") {
        return Ok(Acted::Refused(Box::new(before.row)));
    }
    sqlx::query!(
        r#"
        UPDATE analyses SET
            state = 'cancelled', stage = NULL, heartbeat_at = NULL,
            finished_at = clock_timestamp(), cost = 0, cancelled_by = 'admin'
        WHERE id = $1
        "#,
        id.0,
    )
    .execute(&mut *tx)
    .await?;
    let launcher = before
        .requested_by
        .zip(before.row.launcher.as_deref())
        .map(|(id, login)| Person { id, login });
    audit::record(
        &mut tx,
        &Change {
            actor: Some(actor),
            action: action::ANALYSIS_CANCELLED,
            target: Some(&target(&before.row)),
            user: launcher,
            before: Some(state_label(&before.row.state)),
            after: Some("Cancelled"),
            // An admin's retry took nothing from its launcher.
            detail: launcher.filter(|_| before.row.charged).map(|_| "refunded"),
            note: None,
        },
    )
    .await?;
    let after = row(&mut tx, id).await?;
    tx.commit().await?;
    Ok(after.map_or(Acted::Unknown, Acted::Done))
}

/// What a retry led to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Retried {
    /// A new analysis of the commit, queued.
    Queued(Row),
    /// An analysis of the commit was already under way: the retry is it.
    Joined(Row),
    /// The commit has its city by now: nothing to run.
    Stored,
    /// Its launcher is blocked: nothing to run for them.
    LauncherBlocked,
}

/// Retries a failed analysis: the same commit, for its launcher, charged to
/// no one but counted in the site's cap, and outside their rule of one
/// analysis at a time. A failure is retried once, and never for a blocked
/// launcher.
pub async fn retry(
    pool: &PgPool,
    actor: Person<'_>,
    id: AnalysisId,
) -> Result<Acted<Retried>, sqlx::Error> {
    let mut tx = pool.begin().await?;
    let Some(before) = lock(&mut tx, id).await? else {
        return Ok(Acted::Unknown);
    };
    if before.row.state != "failed" || before.row.retried_as.is_some() {
        return Ok(Acted::Refused(Box::new(before.row)));
    }
    let blocked = sqlx::query_scalar!(
        r#"SELECT blocked_at IS NOT NULL AS "blocked!" FROM users WHERE id = $1"#,
        before.requested_by,
    )
    .fetch_optional(&mut *tx)
    .await?;
    if blocked == Some(true) {
        return Ok(Acted::Done(Retried::LauncherBlocked));
    }
    if stored(&mut tx, &before.row).await? {
        return Ok(Acted::Done(Retried::Stored));
    }
    let Some((retry, joined)) = queue_or_join(&mut tx, id).await? else {
        // Twice an analysis of the commit ended as the retry came: give up.
        return Ok(Acted::Refused(Box::new(before.row)));
    };
    sqlx::query!(
        "UPDATE analyses SET retried_as = $2 WHERE id = $1",
        id.0,
        retry,
    )
    .execute(&mut *tx)
    .await?;
    let Some(after) = row(&mut tx, AnalysisId(retry)).await? else {
        return Ok(Acted::Unknown);
    };
    let launcher = before
        .requested_by
        .zip(before.row.launcher.as_deref())
        .map(|(id, login)| Person { id, login });
    let detail = match (joined, launcher) {
        (true, _) => "joined the analysis under way".to_owned(),
        (false, Some(launcher)) => format!("at no cost to {}", launcher.login),
        (false, None) => "at no cost".to_owned(),
    };
    audit::record(
        &mut tx,
        &Change {
            actor: Some(actor),
            action: action::ANALYSIS_RETRIED,
            target: Some(&target(&before.row)),
            user: launcher,
            before: Some("Failed"),
            after: Some(state_label(&after.state)),
            detail: Some(&detail),
            note: None,
        },
    )
    .await?;
    tx.commit().await?;
    Ok(Acted::Done(if joined {
        Retried::Joined(after)
    } else {
        Retried::Queued(after)
    }))
}

/// Queues a free analysis of the failed one's commit for its launcher, or
/// joins the one under way: its id, and whether it was joined. None when,
/// twice, the one it clashed with ended in between.
async fn queue_or_join(
    tx: &mut PgConnection,
    failed: AnalysisId,
) -> Result<Option<(i64, bool)>, sqlx::Error> {
    for _ in 0..2 {
        let queued = sqlx::query_scalar!(
            r#"
            INSERT INTO analyses
                (repo_id, sha, committed_at, analyzer_version, requested_by, cost, charged)
            SELECT repo_id, sha, committed_at, $2, requested_by, 1, false
            FROM analyses WHERE id = $1
            ON CONFLICT (repo_id, sha) WHERE state IN ('queued', 'building') DO NOTHING
            RETURNING id
            "#,
            failed.0,
            analyzer::ANALYZER_VERSION,
        )
        .fetch_optional(&mut *tx)
        .await?;
        if let Some(retry) = queued {
            return Ok(Some((retry, false)));
        }
        // The commit's analysis under way: the launcher follows it too, as
        // someone else unless they launched it themselves.
        let under_way = sqlx::query_scalar!(
            r#"
            UPDATE analyses AS active SET joined = active.joined
                OR active.requested_by IS DISTINCT FROM failed.requested_by
            FROM analyses AS failed
            WHERE failed.id = $1
              AND active.repo_id = failed.repo_id AND active.sha = failed.sha
              AND active.state IN ('queued', 'building')
            RETURNING active.id
            "#,
            failed.0,
        )
        .fetch_optional(&mut *tx)
        .await?;
        if let Some(retry) = under_way {
            return Ok(Some((retry, true)));
        }
    }
    Ok(None)
}

/// Whether the commit of `row` has its city by the running analyzer.
async fn stored(conn: &mut PgConnection, row: &Row) -> Result<bool, sqlx::Error> {
    let Ok(repo) = RepoName::parse(&format!("{}/{}", row.owner, row.name)) else {
        return Ok(false);
    };
    match results::exists(conn, &repo, &row.sha).await {
        Ok(exists) => Ok(exists),
        Err(StoreError::Database(error)) => Err(error),
        Err(_) => Ok(false),
    }
}
