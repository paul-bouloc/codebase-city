//! The queue's queries. A running analysis is held by its id and its
//! attempt number: once another instance has queued it again or ended it,
//! every write of the former runner matches nothing.

use std::time::Duration;

use sqlx::{PgConnection, PgExecutor, PgPool};

use crate::github::{RepoName, Snapshot};

use super::report::Report;
use super::{AnalysisId, Stage};

/// What enqueuing a commit did.
pub enum Enqueued {
    New(AnalysisId),
    /// An analysis of this commit was already queued or building.
    Existing(AnalysisId),
    /// The analysis it clashed with ended in between: try again.
    Raced,
}

/// Who launches a new analysis, and what it reserves.
pub struct Launch {
    pub requested_by: Option<i64>,
    pub cost: i32,
    /// Whether the cost comes out of the requester's quota.
    pub charged: bool,
}

/// The analysis of this commit queued or building, if any. A request from
/// an older analyzer lowers the version a queued one asks for: after a
/// rollback, nothing would run it otherwise.
pub async fn under_way(
    conn: &mut PgConnection,
    snapshot: &Snapshot,
) -> Result<Option<AnalysisId>, sqlx::Error> {
    let repo = &snapshot.repo;
    sqlx::query!(
        r#"
        UPDATE analyses SET analyzer_version = $4
        FROM repos
        WHERE repos.id = analyses.repo_id
          AND lower(repos.owner) = lower($1) AND lower(repos.name) = lower($2)
          AND analyses.sha = $3
          AND analyses.state = 'queued'
          AND string_to_array(analyses.analyzer_version, '.')::int[]
              > string_to_array($4, '.')::int[]
        "#,
        repo.owner(),
        repo.name(),
        snapshot.sha,
        analyzer::ANALYZER_VERSION,
    )
    .execute(&mut *conn)
    .await?;
    active(conn, snapshot).await
}

/// The analysis of this commit queued or building, if any.
async fn active(
    conn: &mut PgConnection,
    snapshot: &Snapshot,
) -> Result<Option<AnalysisId>, sqlx::Error> {
    let repo = &snapshot.repo;
    let id = sqlx::query_scalar!(
        r#"
        SELECT analyses.id
        FROM analyses JOIN repos ON repos.id = analyses.repo_id
        WHERE lower(repos.owner) = lower($1) AND lower(repos.name) = lower($2)
          AND analyses.sha = $3
          AND analyses.state IN ('queued', 'building')
        "#,
        repo.owner(),
        repo.name(),
        snapshot.sha,
    )
    .fetch_optional(conn)
    .await?;
    Ok(id.map(AnalysisId))
}

pub async fn enqueue(
    conn: &mut PgConnection,
    snapshot: &Snapshot,
    launch: Launch,
) -> Result<Enqueued, sqlx::Error> {
    let repo = &snapshot.repo;
    // Queued meanwhile by another request: lowers the version it asks for,
    // as `under_way` does.
    let row = sqlx::query!(
        r#"
        WITH repo AS (
            INSERT INTO repos (owner, name) VALUES ($1, $2)
            ON CONFLICT (lower(owner), lower(name))
            DO UPDATE SET owner = EXCLUDED.owner, name = EXCLUDED.name
            RETURNING id
        )
        INSERT INTO analyses
            (repo_id, sha, committed_at, analyzer_version, requested_by, cost, charged)
        SELECT id, $3, $4::text::timestamptz, $5, $6, $7, $8 FROM repo
        ON CONFLICT (repo_id, sha) WHERE state IN ('queued', 'building')
        DO UPDATE SET analyzer_version = EXCLUDED.analyzer_version
            WHERE analyses.state = 'queued'
              AND string_to_array(analyses.analyzer_version, '.')::int[]
                  > string_to_array(EXCLUDED.analyzer_version, '.')::int[]
        RETURNING id, (xmax = 0) AS "inserted!"
        "#,
        repo.owner(),
        repo.name(),
        snapshot.sha,
        snapshot.committed_at,
        analyzer::ANALYZER_VERSION,
        launch.requested_by,
        launch.cost,
        launch.charged,
    )
    .fetch_optional(&mut *conn)
    .await?;
    match row {
        Some(row) if row.inserted => return Ok(Enqueued::New(AnalysisId(row.id))),
        Some(row) => return Ok(Enqueued::Existing(AnalysisId(row.id))),
        None => {}
    }
    let existing = active(conn, snapshot).await?;
    Ok(existing.map_or(Enqueued::Raced, Enqueued::Existing))
}

/// An analysis taken by a worker.
#[derive(Clone)]
pub struct Claimed {
    pub id: AnalysisId,
    pub attempt: i32,
    pub repo: RepoName,
    pub sha: String,
    /// As GitHub writes it, for the stored result.
    pub committed_at: String,
    /// When it was queued, which ranks its city among the repository's.
    pub requested_at: String,
    /// When this run took it, to the microsecond: tells this run from the
    /// next one, which may have the same attempt after a clean stop.
    pub started_at: String,
}

/// The report as the database keeps it.
fn json(report: &Report) -> Result<String, sqlx::Error> {
    serde_json::to_string(report).map_err(|error| sqlx::Error::Encode(Box::new(error)))
}

/// Takes the oldest queued analysis this analyzer may run, or nothing. Its
/// report starts again with this run.
pub async fn claim(pool: &PgPool, report: &Report) -> Result<Option<Claimed>, sqlx::Error> {
    let row = sqlx::query!(
        r#"
        WITH claimed AS (
            UPDATE analyses SET
                state = 'building',
                stage = 'downloading',
                analyzer_version = $1,
                attempts = attempts + 1,
                started_at = clock_timestamp(),
                heartbeat_at = clock_timestamp(),
                report = $2::text::jsonb
            WHERE id = (
                SELECT id FROM analyses
                WHERE state = 'queued'
                  AND string_to_array(analyzer_version, '.')::int[]
                      <= string_to_array($1, '.')::int[]
                ORDER BY queued_at, id
                LIMIT 1
                FOR UPDATE SKIP LOCKED
            )
            RETURNING id, repo_id, sha, attempts, committed_at, queued_at, started_at
        )
        SELECT
            claimed.id, claimed.attempts, claimed.sha,
            to_char(claimed.committed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
                AS "committed_at!",
            to_char(claimed.queued_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
                AS "requested_at!",
            to_char(claimed.started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
                AS "started_at!",
            repos.owner, repos.name
        FROM claimed JOIN repos ON repos.id = claimed.repo_id
        "#,
        analyzer::ANALYZER_VERSION,
        json(report)?,
    )
    .fetch_optional(pool)
    .await?;
    let Some(row) = row else {
        return Ok(None);
    };
    // Every stored name came through `RepoName`.
    let repo = RepoName::parse(&format!("{}/{}", row.owner, row.name))
        .map_err(|error| sqlx::Error::Decode(Box::new(error)))?;
    Ok(Some(Claimed {
        id: AnalysisId(row.id),
        attempt: row.attempts,
        repo,
        sha: row.sha,
        committed_at: row.committed_at,
        requested_at: row.requested_at,
        started_at: row.started_at,
    }))
}

/// Says the run is alive. False when it no longer holds the analysis.
///
/// It never waits for the analysis's row: the run itself may hold it, storing
/// its city, and cannot go on while its worker waits here. A row locked by
/// someone else (the run storing, an admin cancelling) still building counts
/// as alive; the next beat tells.
pub async fn heartbeat(pool: &PgPool, job: &Claimed) -> Result<bool, sqlx::Error> {
    let updated = sqlx::query!(
        r#"
        UPDATE analyses SET heartbeat_at = clock_timestamp()
        WHERE id = (
            SELECT id FROM analyses
            WHERE id = $1 AND attempts = $2 AND state = 'building'
            FOR UPDATE SKIP LOCKED
        )
        "#,
        job.id.0,
        job.attempt,
    )
    .execute(pool)
    .await?
    .rows_affected();
    if updated == 1 {
        return Ok(true);
    }
    sqlx::query_scalar!(
        r#"
        SELECT EXISTS (
            SELECT 1 FROM analyses WHERE id = $1 AND attempts = $2 AND state = 'building'
        ) AS "building!"
        "#,
        job.id.0,
        job.attempt,
    )
    .fetch_one(pool)
    .await
}

pub async fn set_stage(pool: &PgPool, job: &Claimed, stage: Stage) -> Result<bool, sqlx::Error> {
    let updated = sqlx::query!(
        r#"
        UPDATE analyses SET stage = $3
        WHERE id = $1 AND attempts = $2 AND state = 'building'
        "#,
        job.id.0,
        job.attempt,
        stage.code(),
    )
    .execute(pool)
    .await?
    .rows_affected();
    Ok(updated == 1)
}

/// Writes how the run goes so far. False when it no longer holds the
/// analysis: ended, cancelled, taken back or queued again, its report stays
/// as it was. A run stopped cleanly and taken again elsewhere keeps its
/// attempt number: its start tells them apart.
pub async fn write_report(
    pool: &PgPool,
    job: &Claimed,
    report: &Report,
) -> Result<bool, sqlx::Error> {
    let updated = sqlx::query!(
        r#"
        UPDATE analyses SET report = $3::text::jsonb
        WHERE id = $1 AND attempts = $2 AND state = 'building'
          AND started_at = $4::text::timestamptz
        "#,
        job.id.0,
        job.attempt,
        json(report)?,
        job.started_at,
    )
    .execute(pool)
    .await?
    .rows_affected();
    Ok(updated == 1)
}

/// Takes what the repository costs once it is downloaded, as the end of
/// the run would: its launcher sees it, and their quota counts it, while it
/// is analyzed. False when the run no longer holds the analysis.
pub async fn charge(pool: &PgPool, job: &Claimed, units: i32) -> Result<bool, sqlx::Error> {
    let updated = sqlx::query!(
        r#"
        UPDATE analyses SET cost = charged_cost(analyses, $3)
        WHERE id = $1 AND attempts = $2 AND state = 'building'
          AND started_at = $4::text::timestamptz
        "#,
        job.id.0,
        job.attempt,
        units,
        job.started_at,
    )
    .execute(pool)
    .await?
    .rows_affected();
    Ok(updated == 1)
}

/// How a run ends.
#[derive(Debug, Clone, Copy)]
pub enum End<'a> {
    /// Done, with the cost of the repository when it was downloaded, or
    /// keeping the reservation when its city was stored meanwhile.
    Done(Option<i32>),
    /// Failed with this code, over this limit when it is one: the launcher
    /// gets back what was reserved.
    Failed(&'a str, Option<u64>),
}

/// Ends a run. A launcher pays the cost of a city built, at most what is
/// left of the quota of the day it was launched, reservation included, and
/// at least the reservation: the quota falls to 0, never below. An analysis
/// not charged to its launcher keeps the whole cost, for the site's cap.
/// `cpu_ms` is the processor time counted so far, for this attempt only: a
/// run taken back and run again keeps the time of its last attempt. The
/// report is the run's last word; none when nothing ran.
pub async fn finish(
    executor: impl PgExecutor<'_>,
    job: &Claimed,
    end: End<'_>,
    cpu_ms: u64,
    report: Option<&Report>,
) -> Result<bool, sqlx::Error> {
    let (error, limit, cost) = match end {
        End::Done(cost) => (None, None, cost),
        End::Failed(code, limit) => (Some(code), limit, None),
    };
    let limit = limit.map(|limit| i64::try_from(limit).unwrap_or(i64::MAX));
    let report = report.map(json).transpose()?;
    let updated = sqlx::query!(
        r#"
        UPDATE analyses SET
            state = CASE WHEN $3::text IS NULL THEN 'done' ELSE 'failed' END,
            error = $3,
            failure_limit = $5,
            stage = NULL,
            heartbeat_at = NULL,
            finished_at = clock_timestamp(),
            cpu_ms = $6,
            report = $7::text::jsonb,
            cost = CASE
                WHEN $3::text IS NOT NULL THEN 0
                -- Stored meanwhile: the reservation stays, but a tool pays nothing.
                WHEN $4::int IS NULL THEN
                    CASE WHEN charged AND requested_by IS NULL THEN 0 ELSE cost END
                ELSE charged_cost(analyses, $4::int)
            END
        WHERE id = $1 AND attempts = $2 AND state = 'building'
        "#,
        job.id.0,
        job.attempt,
        error,
        cost,
        limit,
        i64::try_from(cpu_ms).unwrap_or(i64::MAX),
        report,
    )
    .execute(executor)
    .await?
    .rows_affected();
    Ok(updated == 1)
}

/// Records the processor time of a run past its time or cancelled, counted
/// once its computation ended. False when the run was taken back meanwhile.
/// A computation still running when the server stops is not recorded.
pub async fn record_cpu(pool: &PgPool, job: &Claimed, cpu_ms: u64) -> Result<bool, sqlx::Error> {
    let updated = sqlx::query!(
        r#"
        UPDATE analyses SET cpu_ms = $3
        WHERE id = $1 AND attempts = $2 AND state IN ('failed', 'cancelled')
        "#,
        job.id.0,
        job.attempt,
        i64::try_from(cpu_ms).unwrap_or(i64::MAX),
    )
    .execute(pool)
    .await?
    .rows_affected();
    Ok(updated == 1)
}

/// Queues a run again on a clean stop, without counting the attempt. Its
/// report goes: the next run tells its own.
pub async fn release(pool: &PgPool, job: &Claimed) -> Result<bool, sqlx::Error> {
    let updated = sqlx::query!(
        r#"
        UPDATE analyses SET
            state = 'queued',
            stage = NULL,
            heartbeat_at = NULL,
            report = NULL,
            attempts = attempts - 1
        WHERE id = $1 AND attempts = $2 AND state = 'building'
        "#,
        job.id.0,
        job.attempt,
    )
    .execute(pool)
    .await?
    .rows_affected();
    Ok(updated == 1)
}

/// Queues again the building analyses silent for longer than `silence`,
/// or fails them as interrupted once they have used `max_attempts`. One
/// queued again loses its report; one failed keeps it, where it stopped.
/// Returns how many were queued again and how many failed.
pub async fn reap(
    pool: &PgPool,
    silence: Duration,
    max_attempts: i32,
) -> Result<(u64, u64), sqlx::Error> {
    let states = sqlx::query_scalar!(
        r#"
        UPDATE analyses SET
            state = CASE WHEN attempts >= $2 THEN 'failed' ELSE 'queued' END,
            error = CASE WHEN attempts >= $2 THEN 'interrupted' END,
            finished_at = CASE WHEN attempts >= $2 THEN clock_timestamp() END,
            cost = CASE WHEN attempts >= $2 THEN 0 ELSE cost END,
            report = CASE WHEN attempts >= $2 THEN report END,
            stage = NULL,
            heartbeat_at = NULL
        WHERE state = 'building'
          AND heartbeat_at < clock_timestamp() - make_interval(secs => $1)
        RETURNING state
        "#,
        silence.as_secs_f64(),
        max_attempts,
    )
    .fetch_all(pool)
    .await?;
    let failed = states.iter().filter(|state| *state == "failed").count() as u64;
    Ok((states.len() as u64 - failed, failed))
}

/// Cancels a queued analysis for an admin or a tool, and gives back what it
/// reserved. False when it is not queued.
pub async fn cancel(pool: &PgPool, id: AnalysisId) -> Result<bool, sqlx::Error> {
    let updated = sqlx::query!(
        r#"
        UPDATE analyses SET
            state = 'cancelled', finished_at = clock_timestamp(), cost = 0,
            cancelled_by = 'admin'
        WHERE id = $1 AND state = 'queued'
        "#,
        id.0,
    )
    .execute(pool)
    .await?
    .rows_affected();
    Ok(updated == 1)
}

/// Notes that someone other than its launcher joined an analysis. A tool
/// counts as someone else.
pub async fn join(
    conn: &mut PgConnection,
    id: AnalysisId,
    requester: Option<i64>,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        r#"
        UPDATE analyses SET joined = true
        WHERE id = $1 AND requested_by IS DISTINCT FROM $2 AND NOT joined
        "#,
        id.0,
        requester,
    )
    .execute(conn)
    .await
    .map(|_| ())
}

/// Cancels a queued analysis for its launcher, unless someone else joined
/// it, and gives back what it reserved.
pub async fn cancel_launched(
    pool: &PgPool,
    id: AnalysisId,
    launcher: i64,
) -> Result<bool, sqlx::Error> {
    let updated = sqlx::query!(
        r#"
        UPDATE analyses SET
            state = 'cancelled', finished_at = clock_timestamp(), cost = 0,
            cancelled_by = 'launcher'
        WHERE id = $1 AND state = 'queued' AND requested_by = $2 AND NOT joined
        "#,
        id.0,
        launcher,
    )
    .execute(pool)
    .await?
    .rows_affected();
    Ok(updated == 1)
}

/// The rank of a queued analysis, from 1, or nothing once it left the queue.
pub async fn position(pool: &PgPool, id: AnalysisId) -> Result<Option<u64>, sqlx::Error> {
    let rank = sqlx::query_scalar!(
        r#"
        SELECT count(*) AS "rank!"
        FROM analyses AS ahead, analyses AS this
        WHERE this.id = $1 AND this.state = 'queued'
          AND ahead.state = 'queued'
          AND (ahead.queued_at, ahead.id) <= (this.queued_at, this.id)
        "#,
        id.0,
    )
    .fetch_one(pool)
    .await?;
    Ok(u64::try_from(rank).ok().filter(|&rank| rank > 0))
}

pub struct Row {
    pub owner: String,
    pub name: String,
    pub sha: String,
    pub analyzer_version: String,
    pub state: String,
    pub stage: Option<String>,
    pub error: Option<String>,
    /// The limit the failure went over, as it was then.
    pub failure_limit: Option<i64>,
    pub attempts: i32,
    pub requested_by: Option<i64>,
    pub cost: i32,
    pub charged: bool,
    /// `launcher` or `admin`, once cancelled; unknown for older ones.
    pub cancelled_by: Option<String>,
    pub queued_at: String,
    pub started_at: Option<String>,
    pub finished_at: Option<String>,
}

/// An analysis and its rank in the queue, from 1 while queued, 0 once it
/// has left it: one statement, so both are seen at the same moment.
pub async fn get_ranked(pool: &PgPool, id: AnalysisId) -> Result<Option<(Row, i64)>, sqlx::Error> {
    let found = sqlx::query!(
        r#"
        SELECT repos.owner, repos.name, analyses.sha, analyses.analyzer_version,
               analyses.state, analyses.stage, analyses.error, analyses.failure_limit,
               analyses.attempts,
               analyses.requested_by, analyses.cost, analyses.charged, analyses.cancelled_by,
               to_char(analyses.queued_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
                   AS "queued_at!",
               to_char(analyses.started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
                   AS started_at,
               to_char(analyses.finished_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
                   AS finished_at,
               CASE WHEN analyses.state = 'queued' THEN (
                   SELECT count(*) FROM analyses AS ahead
                   WHERE ahead.state = 'queued'
                     AND (ahead.queued_at, ahead.id) <= (analyses.queued_at, analyses.id)
               ) ELSE 0 END AS "rank!"
        FROM analyses JOIN repos ON repos.id = analyses.repo_id
        WHERE analyses.id = $1
        "#,
        id.0,
    )
    .fetch_optional(pool)
    .await?;
    Ok(found.map(|found| {
        let row = Row {
            owner: found.owner,
            name: found.name,
            sha: found.sha,
            analyzer_version: found.analyzer_version,
            state: found.state,
            stage: found.stage,
            error: found.error,
            failure_limit: found.failure_limit,
            attempts: found.attempts,
            requested_by: found.requested_by,
            cost: found.cost,
            charged: found.charged,
            cancelled_by: found.cancelled_by,
            queued_at: found.queued_at,
            started_at: found.started_at,
            finished_at: found.finished_at,
        };
        (row, found.rank)
    }))
}

/// The analysis of a repository queued or building: when there are
/// several, the one building, whose progress shows, then the one queued
/// last.
pub async fn under_way_in(
    pool: &PgPool,
    repo: &RepoName,
) -> Result<Option<(AnalysisId, Row)>, sqlx::Error> {
    let found = sqlx::query!(
        r#"
        SELECT analyses.id, repos.owner, repos.name, analyses.sha, analyses.analyzer_version,
               analyses.state, analyses.stage, analyses.error, analyses.failure_limit,
               analyses.attempts,
               analyses.requested_by, analyses.cost, analyses.charged, analyses.cancelled_by,
               to_char(analyses.queued_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
                   AS "queued_at!",
               to_char(analyses.started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
                   AS started_at,
               to_char(analyses.finished_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
                   AS finished_at
        FROM analyses JOIN repos ON repos.id = analyses.repo_id
        WHERE lower(repos.owner) = lower($1) AND lower(repos.name) = lower($2)
          AND analyses.state IN ('queued', 'building')
        ORDER BY analyses.state = 'building' DESC, analyses.queued_at DESC, analyses.id DESC
        LIMIT 1
        "#,
        repo.owner(),
        repo.name(),
    )
    .fetch_optional(pool)
    .await?;
    Ok(found.map(|found| {
        let row = Row {
            owner: found.owner,
            name: found.name,
            sha: found.sha,
            analyzer_version: found.analyzer_version,
            state: found.state,
            stage: found.stage,
            error: found.error,
            failure_limit: found.failure_limit,
            attempts: found.attempts,
            requested_by: found.requested_by,
            cost: found.cost,
            charged: found.charged,
            cancelled_by: found.cancelled_by,
            queued_at: found.queued_at,
            started_at: found.started_at,
            finished_at: found.finished_at,
        };
        (AnalysisId(found.id), row)
    }))
}

pub async fn get(pool: &PgPool, id: AnalysisId) -> Result<Option<Row>, sqlx::Error> {
    sqlx::query_as!(
        Row,
        r#"
        SELECT repos.owner, repos.name, analyses.sha, analyses.analyzer_version,
               analyses.state, analyses.stage, analyses.error, analyses.failure_limit,
               analyses.attempts,
               analyses.requested_by, analyses.cost, analyses.charged, analyses.cancelled_by,
               to_char(analyses.queued_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
                   AS "queued_at!",
               to_char(analyses.started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
                   AS started_at,
               to_char(analyses.finished_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
                   AS finished_at
        FROM analyses JOIN repos ON repos.id = analyses.repo_id
        WHERE analyses.id = $1
        "#,
        id.0,
    )
    .fetch_optional(pool)
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ingest::Limits;
    use crate::queue::report::Phase;

    async fn queued(pool: &PgPool) {
        sqlx::raw_sql(
            "INSERT INTO repos (owner, name) VALUES ('acme', 'harbor');
             INSERT INTO analyses (repo_id, sha, committed_at, analyzer_version)
             SELECT id, repeat('a', 40), now(), '0.1' FROM repos",
        )
        .execute(pool)
        .await
        .unwrap();
    }

    #[sqlx::test(migrator = "crate::store::MIGRATOR")]
    async fn a_run_stopped_cleanly_writes_nothing_on_the_next_one(pool: PgPool) {
        queued(&pool).await;
        let start = Report::start(&Limits::default());
        let first = claim(&pool, &start).await.unwrap().unwrap();
        assert!(release(&pool, &first).await.unwrap());
        let second = claim(&pool, &start).await.unwrap().unwrap();
        // The same attempt number, as after any clean stop.
        assert_eq!(first.attempt, second.attempt);

        let mut late = start.clone();
        late.enter(Phase::Mapping, 9_000);
        assert!(!write_report(&pool, &first, &late).await.unwrap());
        assert!(write_report(&pool, &second, &late).await.unwrap());
    }
}
