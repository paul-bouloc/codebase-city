//! The state of the site on the admin's first page: what needs a hand, today
//! beside the last 30 days, and what the database takes. Days are UTC, as
//! quotas are; an analysis belongs to the day it was launched.

use std::time::Duration;

use sqlx::{PgConnection, PgPool};

use super::admin_analyses::{self, Row};
use crate::github::RetryPolicy;
use crate::queue::{Failure, FailureFamily};
use crate::settings::{self, Settings};

/// Days the charts show, today included.
pub const DAYS: i32 = 30;
/// Latest analyses listed.
const LATEST: i64 = 4;

/// The failure rate looks at this many of the last analyses that ended,
/// launched within [`RATE_DAYS`].
const RATE_OVER: i64 = 50;
/// Older failures no longer ask for anything.
const RATE_DAYS: i32 = 7;
/// Below this many, one failure would weigh too much.
const RATE_FROM: i64 = 10;
/// The site's cap reached before this hour, UTC, is worth a word.
const EARLY: Duration = Duration::from_secs(18 * 60 * 60);
/// The shortest time without a start before a line is stuck.
const PATIENCE: Duration = Duration::from_secs(10 * 60);
/// What a slot may take beyond its delays: reading, storing, trying again.
const MARGIN: Duration = Duration::from_secs(60);
/// An analysis is queued again after a minute of silence: past two, nothing
/// looks after it.
const SILENCE: Duration = Duration::from_secs(2 * 60);

/// Failures counted by family, in the order of [`FailureFamily::ALL`].
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Failures([i64; FailureFamily::ALL.len()]);

impl Failures {
    fn add(&mut self, code: &str, count: i64) {
        self.0[Failure::from_code(code).family() as usize] += count;
    }

    pub fn of(&self, family: FailureFamily) -> i64 {
        self.0[family as usize]
    }

    pub fn total(&self) -> i64 {
        self.0.iter().sum()
    }
}

/// What was launched on one day.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Day {
    /// `YYYY-MM-DD`, UTC.
    pub day: String,
    /// Units that count in the site's cap.
    pub units: i64,
    pub launched: i64,
    /// Done or failed: what a share of failures is out of.
    pub ended: i64,
    pub cpu_ms: i64,
    pub failures: Failures,
}

/// The line, now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Line {
    pub building: i64,
    pub queued: i64,
    /// How long the first in line has waited.
    pub oldest_ms: Option<i64>,
}

/// Why nothing seems to move.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StuckBy {
    /// The first in line waits, and nothing has started for a while.
    Waiting,
    /// It is building, but whoever runs it stopped answering.
    Silent,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Stuck {
    pub by: StuckBy,
    pub id: i64,
    /// `owner/name`
    pub repo: String,
    /// When it was queued, or last answered. RFC 3339, UTC.
    pub since: String,
    /// How long nothing has moved.
    pub for_ms: i64,
}

/// What needs a hand. Each lasts as long as its condition.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Alerts {
    pub stuck: Option<Stuck>,
    /// The failures among the last analyses that ended, and how many those are.
    pub failing: Option<(Failures, i64)>,
    /// When the launch that filled today's cap came. RFC 3339, UTC.
    pub limit_reached_at: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Storage {
    pub database_bytes: i64,
    /// Repositories with a stored city.
    pub cities: i64,
    /// What the stored results of one city weigh together, on average.
    pub average_bytes: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Dashboard {
    /// When it was read. RFC 3339, UTC.
    pub at: String,
    /// The next midnight UTC, RFC 3339.
    pub resets_at: String,
    /// Units the site takes in a day.
    pub site_limit: i64,
    pub alerts: Alerts,
    pub line: Line,
    /// Users seen today.
    pub active: i64,
    /// Accounts opened today.
    pub signed_up: i64,
    /// [`DAYS`] of them, today last.
    pub days: Vec<Day>,
    pub storage: Storage,
    pub latest: Vec<Row>,
}

/// Everything at once, so that its numbers agree.
pub async fn read(pool: &PgPool) -> Result<Dashboard, sqlx::Error> {
    let mut tx = pool.begin().await?;
    sqlx::query!("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        .execute(&mut *tx)
        .await?;
    let settings = settings::read_in(&mut tx).await?;
    let now = sqlx::query!(
        r#"
        SELECT
            to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "at!",
            to_char(
                (date_trunc('day', now(), 'UTC') + interval '24 hours') AT TIME ZONE 'UTC',
                'YYYY-MM-DD"T"HH24:MI:SS"Z"'
            ) AS "resets_at!",
            (
                SELECT count(*) FROM users WHERE last_seen_at >= date_trunc('day', now(), 'UTC')
            ) AS "active!",
            (
                SELECT count(*) FROM users WHERE created_at >= date_trunc('day', now(), 'UTC')
            ) AS "signed_up!"
        "#,
    )
    .fetch_one(&mut *tx)
    .await?;
    let dashboard = Dashboard {
        at: now.at,
        resets_at: now.resets_at,
        site_limit: settings.site_limit,
        alerts: Alerts {
            stuck: stuck(&mut tx, patience(&settings)).await?,
            failing: failing(&mut tx).await?,
            limit_reached_at: limit_reached(&mut tx, settings.site_limit).await?,
        },
        line: line(&mut tx).await?,
        active: now.active,
        signed_up: now.signed_up,
        days: days(&mut tx).await?,
        storage: storage(&mut tx).await?,
        latest: admin_analyses::latest(&mut tx, LATEST).await?,
    };
    tx.commit().await?;
    Ok(dashboard)
}

async fn days(conn: &mut PgConnection) -> Result<Vec<Day>, sqlx::Error> {
    let mut days: Vec<Day> = sqlx::query!(
        r#"
        SELECT
            to_char(days.day, 'YYYY-MM-DD') AS "day!",
            COALESCE(launched.units, 0) AS "units!",
            COALESCE(launched.launched, 0) AS "launched!",
            COALESCE(launched.ended, 0) AS "ended!",
            COALESCE(launched.cpu_ms, 0) AS "cpu_ms!"
        FROM (
            SELECT (now() AT TIME ZONE 'UTC')::date - ago AS day
            FROM generate_series(0, $1::int - 1) AS ago
        ) AS days
        LEFT JOIN (
            SELECT
                (queued_at AT TIME ZONE 'UTC')::date AS day,
                sum(cost)::bigint AS units,
                count(*) AS launched,
                count(*) FILTER (WHERE state IN ('done', 'failed')) AS ended,
                sum(analyses.cpu_ms)::bigint AS cpu_ms
            FROM analyses
            WHERE queued_at >= date_trunc('day', now(), 'UTC')
                - ($1::int - 1) * interval '24 hours'
            GROUP BY 1
        ) AS launched USING (day)
        ORDER BY days.day
        "#,
        DAYS,
    )
    .fetch_all(&mut *conn)
    .await?
    .into_iter()
    .map(|row| Day {
        day: row.day,
        units: row.units,
        launched: row.launched,
        ended: row.ended,
        cpu_ms: row.cpu_ms,
        failures: Failures::default(),
    })
    .collect();
    let failures = sqlx::query!(
        r#"
        SELECT
            to_char((queued_at AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS "day!",
            error AS "error!", count(*) AS "count!"
        FROM analyses
        WHERE state = 'failed'
          AND queued_at >= date_trunc('day', now(), 'UTC')
              - ($1::int - 1) * interval '24 hours'
        GROUP BY 1, 2
        "#,
        DAYS,
    )
    .fetch_all(conn)
    .await?;
    for failed in failures {
        if let Some(day) = days.iter_mut().find(|day| day.day == failed.day) {
            day.failures.add(&failed.error, failed.count);
        }
    }
    Ok(days)
}

async fn line(conn: &mut PgConnection) -> Result<Line, sqlx::Error> {
    let line = sqlx::query_as!(
        Line,
        r#"
        SELECT
            count(*) FILTER (WHERE state = 'building') AS "building!",
            count(*) FILTER (WHERE state = 'queued') AS "queued!",
            (extract(epoch FROM
                now() - min(queued_at) FILTER (WHERE state = 'queued')
            ) * 1000)::bigint AS "oldest_ms?"
        FROM analyses WHERE state IN ('queued', 'building')
        "#,
    )
    .fetch_one(conn)
    .await?;
    Ok(Line {
        // `now()` is when the transaction began: a launch may be a hair later.
        oldest_ms: line.oldest_ms.map(|ms| ms.max(0)),
        ..line
    })
}

/// How long nothing may start while an analysis waits. Every slot may be held
/// for as long as GitHub's rate limit is waited out, then a download and an
/// analysis take under the settings.
fn patience(settings: &Settings) -> Duration {
    let held = RetryPolicy::default().max_rate_limit_wait
        + settings.limits().download
        + settings.analysis_timeout();
    PATIENCE.max(held + MARGIN)
}

/// The analysis nothing looks after any more, if any. A line that is only
/// long is not stuck: something in it started a moment ago.
async fn stuck(conn: &mut PgConnection, patience: Duration) -> Result<Option<Stuck>, sqlx::Error> {
    let silent = sqlx::query!(
        r#"
        SELECT
            analyses.id AS "id!", repos.owner || '/' || repos.name AS "repo!",
            to_char(heartbeat_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "since!",
            (extract(epoch FROM now() - heartbeat_at) * 1000)::bigint AS "for_ms!"
        FROM analyses JOIN repos ON repos.id = analyses.repo_id
        WHERE state = 'building' AND heartbeat_at < now() - make_interval(secs => $1)
        ORDER BY heartbeat_at, analyses.id
        LIMIT 1
        "#,
        SILENCE.as_secs_f64(),
    )
    .fetch_optional(&mut *conn)
    .await?;
    if let Some(row) = silent {
        return Ok(Some(Stuck {
            by: StuckBy::Silent,
            id: row.id,
            repo: row.repo,
            since: row.since,
            for_ms: row.for_ms,
        }));
    }
    let waiting = sqlx::query!(
        r#"
        SELECT
            first.id AS "id!", first.repo AS "repo!",
            to_char(first.queued_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
                AS "since!",
            (extract(epoch FROM now() - first.still_since) * 1000)::bigint AS "for_ms!"
        FROM (
            SELECT
                analyses.id, repos.owner || '/' || repos.name AS repo, queued_at,
                -- GREATEST skips the null of a site where nothing ever started.
                GREATEST(queued_at, (
                    SELECT max(started_at) FROM analyses
                    WHERE queued_at >= now() - $2::int * interval '24 hours'
                )) AS still_since
            FROM analyses JOIN repos ON repos.id = analyses.repo_id
            WHERE state = 'queued'
            ORDER BY queued_at, analyses.id
            LIMIT 1
        ) AS first
        WHERE first.still_since < now() - make_interval(secs => $1)
        "#,
        patience.as_secs_f64(),
        DAYS,
    )
    .fetch_optional(conn)
    .await?;
    Ok(waiting.map(|row| Stuck {
        by: StuckBy::Waiting,
        id: row.id,
        repo: row.repo,
        since: row.since,
        for_ms: row.for_ms,
    }))
}

/// The failures among the last analyses that ended, when they are too many.
async fn failing(conn: &mut PgConnection) -> Result<Option<(Failures, i64)>, sqlx::Error> {
    let rows = sqlx::query!(
        r#"
        SELECT error, count(*) AS "count!"
        FROM (
            SELECT error FROM analyses
            WHERE state IN ('done', 'failed')
              AND queued_at >= now() - $1::int * interval '24 hours'
            ORDER BY queued_at DESC, id DESC
            LIMIT $2
        ) AS last
        GROUP BY error
        "#,
        RATE_DAYS,
        RATE_OVER,
    )
    .fetch_all(conn)
    .await?;
    let ended = rows.iter().map(|row| row.count).sum();
    let mut failures = Failures::default();
    for row in rows {
        // Only a failure has an error.
        if let Some(error) = row.error {
            failures.add(&error, row.count);
        }
    }
    Ok(too_many(failures.total(), ended).then_some((failures, ended)))
}

/// More than one in ten, over enough analyses to tell.
fn too_many(failed: i64, ended: i64) -> bool {
    ended >= RATE_FROM && failed * 10 > ended
}

/// When today's launches filled the site's cap, if they did early. Worked out
/// from the cap and the costs of now: after a change of cap, or when a launch
/// turned out to cost more, it is the time of the launch, not of the change.
async fn limit_reached(conn: &mut PgConnection, limit: i64) -> Result<Option<String>, sqlx::Error> {
    let reached = sqlx::query!(
        r#"
        SELECT
            to_char(queued_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "at!",
            extract(epoch FROM queued_at - date_trunc('day', now(), 'UTC'))::float8
                AS "into_day!"
        FROM (
            SELECT queued_at, id, sum(cost) OVER (ORDER BY queued_at, id) AS used
            FROM analyses
            WHERE queued_at >= date_trunc('day', now(), 'UTC')
        ) AS launches
        WHERE used >= $1
        ORDER BY queued_at, id
        LIMIT 1
        "#,
        limit,
    )
    .fetch_optional(conn)
    .await?;
    Ok(reached
        .filter(|reached| early(reached.into_day))
        .map(|reached| reached.at))
}

/// Whether this many seconds into a day is too soon for its cap to be full.
fn early(into_day: f64) -> bool {
    into_day < EARLY.as_secs_f64()
}

async fn storage(conn: &mut PgConnection) -> Result<Storage, sqlx::Error> {
    sqlx::query_as!(
        Storage,
        r#"
        SELECT
            pg_database_size(current_database()) AS "database_bytes!",
            (SELECT count(DISTINCT repo_id) FROM results) AS "cities!",
            (
                SELECT (
                    sum(stored_size + COALESCE(octet_length(preview), 0))
                    / NULLIF(count(DISTINCT repo_id), 0)
                )::bigint FROM results
            ) AS "average_bytes?"
        "#,
    )
    .fetch_one(conn)
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_failure_rate_speaks_above_one_in_ten() {
        assert!(!too_many(5, 50));
        assert!(too_many(6, 50));
        assert!(!too_many(1, 10));
        assert!(too_many(2, 10));
        // Too few to tell.
        assert!(!too_many(9, 9));
        assert!(!too_many(0, 0));
    }

    #[test]
    fn the_cap_is_reached_early_before_six_in_the_evening() {
        assert!(early(0.0));
        assert!(early(18.0 * 3600.0 - 1.0));
        assert!(!early(18.0 * 3600.0));
    }

    #[test]
    fn a_line_waits_ten_minutes_or_as_long_as_the_settings_let_builds_run() {
        let mut settings = Settings::default();
        assert_eq!(patience(&settings), Duration::from_secs(600));
        settings.download_seconds = 600;
        settings.analysis_seconds = 1800;
        assert_eq!(patience(&settings), Duration::from_secs(2760));
    }

    #[test]
    fn failures_count_by_family() {
        let mut failures = Failures::default();
        failures.add("too_many_files", 2);
        failures.add("archive_too_large", 1);
        failures.add("from_a_newer_version", 1);
        assert_eq!(failures.of(FailureFamily::TooLarge), 3);
        assert_eq!(failures.of(FailureFamily::Internal), 1);
        assert_eq!(failures.of(FailureFamily::Github), 0);
        assert_eq!(failures.total(), 4);
    }
}
