//! The queue's queries. A running analysis is held by its id and its
//! attempt number: once another instance has queued it again or ended it,
//! every write of the former runner matches nothing.

use std::time::Duration;

use sqlx::PgPool;

use crate::github::{RepoName, Snapshot};

use super::{AnalysisId, Stage};

/// What enqueuing a commit did.
pub enum Enqueued {
    New(AnalysisId),
    /// An analysis of this commit was already queued or building.
    Existing(AnalysisId),
    /// The analysis it clashed with ended in between: try again.
    Raced,
}

pub async fn enqueue(pool: &PgPool, snapshot: &Snapshot) -> Result<Enqueued, sqlx::Error> {
    let repo = &snapshot.repo;
    // A request from an older analyzer lowers the version a queued analysis
    // asks for: after a rollback, nothing would run it otherwise.
    let row = sqlx::query!(
        r#"
        WITH repo AS (
            INSERT INTO repos (owner, name) VALUES ($1, $2)
            ON CONFLICT (lower(owner), lower(name))
            DO UPDATE SET owner = EXCLUDED.owner, name = EXCLUDED.name
            RETURNING id
        )
        INSERT INTO analyses (repo_id, sha, committed_at, analyzer_version)
        SELECT id, $3, $4::text::timestamptz, $5 FROM repo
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
    )
    .fetch_optional(pool)
    .await?;
    match row {
        Some(row) if row.inserted => return Ok(Enqueued::New(AnalysisId(row.id))),
        Some(row) => return Ok(Enqueued::Existing(AnalysisId(row.id))),
        None => {}
    }
    let existing = sqlx::query_scalar!(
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
    .fetch_optional(pool)
    .await?;
    Ok(existing.map_or(Enqueued::Raced, |id| Enqueued::Existing(AnalysisId(id))))
}

/// An analysis taken by a worker.
pub struct Claimed {
    pub id: AnalysisId,
    pub attempt: i32,
    pub repo: RepoName,
    pub sha: String,
    /// As GitHub writes it, for the stored result.
    pub committed_at: String,
    /// When it was queued, which ranks its city among the repository's.
    pub requested_at: String,
}

/// Takes the oldest queued analysis this analyzer may run, or nothing.
pub async fn claim(pool: &PgPool) -> Result<Option<Claimed>, sqlx::Error> {
    let row = sqlx::query!(
        r#"
        WITH claimed AS (
            UPDATE analyses SET
                state = 'building',
                stage = 'downloading',
                analyzer_version = $1,
                attempts = attempts + 1,
                started_at = clock_timestamp(),
                heartbeat_at = clock_timestamp()
            WHERE id = (
                SELECT id FROM analyses
                WHERE state = 'queued'
                  AND string_to_array(analyzer_version, '.')::int[]
                      <= string_to_array($1, '.')::int[]
                ORDER BY queued_at, id
                LIMIT 1
                FOR UPDATE SKIP LOCKED
            )
            RETURNING id, repo_id, sha, attempts, committed_at, queued_at
        )
        SELECT
            claimed.id, claimed.attempts, claimed.sha,
            to_char(claimed.committed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
                AS "committed_at!",
            to_char(claimed.queued_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
                AS "requested_at!",
            repos.owner, repos.name
        FROM claimed JOIN repos ON repos.id = claimed.repo_id
        "#,
        analyzer::ANALYZER_VERSION,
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
    }))
}

/// Says the run is alive. False when it no longer holds the analysis.
pub async fn heartbeat(pool: &PgPool, job: &Claimed) -> Result<bool, sqlx::Error> {
    let updated = sqlx::query!(
        r#"
        UPDATE analyses SET heartbeat_at = clock_timestamp()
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

/// Ends a run: done without an error, failed with one.
pub async fn finish(
    pool: &PgPool,
    job: &Claimed,
    error: Option<&str>,
) -> Result<bool, sqlx::Error> {
    let updated = sqlx::query!(
        r#"
        UPDATE analyses SET
            state = CASE WHEN $3::text IS NULL THEN 'done' ELSE 'failed' END,
            error = $3,
            stage = NULL,
            heartbeat_at = NULL,
            finished_at = clock_timestamp()
        WHERE id = $1 AND attempts = $2 AND state = 'building'
        "#,
        job.id.0,
        job.attempt,
        error,
    )
    .execute(pool)
    .await?
    .rows_affected();
    Ok(updated == 1)
}

/// Queues a run again on a clean stop, without counting the attempt.
pub async fn release(pool: &PgPool, job: &Claimed) -> Result<bool, sqlx::Error> {
    let updated = sqlx::query!(
        r#"
        UPDATE analyses SET
            state = 'queued',
            stage = NULL,
            heartbeat_at = NULL,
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
/// or fails them as interrupted once they have used `max_attempts`.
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

/// Cancels a queued analysis. False when it is not queued.
pub async fn cancel(pool: &PgPool, id: AnalysisId) -> Result<bool, sqlx::Error> {
    let updated = sqlx::query!(
        r#"
        UPDATE analyses SET state = 'cancelled', finished_at = clock_timestamp()
        WHERE id = $1 AND state = 'queued'
        "#,
        id.0,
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
    pub attempts: i32,
}

pub async fn get(pool: &PgPool, id: AnalysisId) -> Result<Option<Row>, sqlx::Error> {
    sqlx::query_as!(
        Row,
        r#"
        SELECT repos.owner, repos.name, analyses.sha, analyses.analyzer_version,
               analyses.state, analyses.stage, analyses.error, analyses.attempts
        FROM analyses JOIN repos ON repos.id = analyses.repo_id
        WHERE analyses.id = $1
        "#,
        id.0,
    )
    .fetch_optional(pool)
    .await
}

/// Analyses one server runs at once, from the settings: 2 when missing or
/// not a number, and between 1 and 16 otherwise.
pub async fn parallel_setting(pool: &PgPool) -> Result<usize, sqlx::Error> {
    let value = sqlx::query_scalar!(
        r#"
        SELECT GREATEST(1, LEAST(floor(value::numeric), 16))::int AS "parallel!"
        FROM settings
        WHERE key = 'analyses_parallel' AND jsonb_typeof(value) = 'number'
        "#,
    )
    .fetch_optional(pool)
    .await?;
    Ok(value
        .and_then(|value| usize::try_from(value).ok())
        .unwrap_or(2))
}
