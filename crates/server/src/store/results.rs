//! Analysis results, stored as brotli-compressed JSON by repository, commit
//! and analyzer version. Only the latest few commits of a repository are
//! kept.

use std::fmt;
use std::io::{Read, Write};

use model::{AnalysisResult, FORMAT_VERSION, InvalidResult};
use sqlx::{PgConnection, PgExecutor, PgPool};

use super::audit;
use crate::github::RepoName;
use crate::preview::Summary;
use crate::thumbnail;

/// Brotli quality, from 0 to 11.
const QUALITY: u32 = 9;
/// Brotli window, as a power of two: the largest the format allows.
const WINDOW: u32 = 24;
/// Above this, a result is refused rather than stored: twenty times the
/// largest reference repository.
pub const MAX_STORED_BYTES: usize = 16 * 1024 * 1024;
/// Commits kept per repository when the setting is missing or not a number,
/// so a bad setting neither stops the retention nor fails every save.
const DEFAULT_KEPT_PER_REPO: i64 = 3;

/// A result a save removed: its commit, and whether it was of an older
/// format.
struct Removed {
    sha: String,
    outdated: bool,
}

#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error("invalid result: {0}")]
    Invalid(#[from] InvalidResult),
    #[error("the result names an invalid repository")]
    RepoName,
    #[error("the result names an invalid commit SHA")]
    Sha,
    #[error("the result takes {0} bytes once compressed, above the limit")]
    TooLarge(usize),
    #[error("could not serialize the result: {0}")]
    Json(#[from] serde_json::Error),
    #[error("could not compress the result: {0}")]
    Compression(#[from] std::io::Error),
    #[error(transparent)]
    Database(#[from] sqlx::Error),
}

/// A result checked and compressed, ready to store. Encoding is CPU work,
/// so an async caller runs it in `spawn_blocking`.
#[derive(Clone)]
pub struct Encoded {
    repo: RepoName,
    sha: String,
    analyzer_version: String,
    body: Vec<u8>,
    raw_size: usize,
    summary: Summary,
    thumbnail: String,
    preview: Option<Vec<u8>>,
}

/// Sizes instead of the body, which can weigh megabytes in a log line.
impl fmt::Debug for Encoded {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Encoded")
            .field("repo", &self.repo)
            .field("sha", &self.sha)
            .field("analyzer_version", &self.analyzer_version)
            .field("raw_size", &self.raw_size)
            .field("stored_size", &self.body.len())
            .field("summary", &self.summary)
            .field("thumbnail_size", &self.thumbnail.len())
            .field("preview_size", &self.preview.as_ref().map(Vec::len))
            .finish()
    }
}

impl Encoded {
    pub fn raw_size(&self) -> usize {
        self.raw_size
    }

    pub fn stored_size(&self) -> usize {
        self.body.len()
    }

    /// The same result with its social preview, stored with it.
    pub fn with_preview(self, preview: Option<Vec<u8>>) -> Self {
        Self { preview, ..self }
    }
}

/// Validates, serializes and compresses a result.
pub fn encode(result: &AnalysisResult) -> Result<Encoded, StoreError> {
    encode_within(result, MAX_STORED_BYTES)
}

fn encode_within(result: &AnalysisResult, max_stored_bytes: usize) -> Result<Encoded, StoreError> {
    result.validate()?;
    let repo = RepoName::parse(&format!("{}/{}", result.repo.owner, result.repo.name))
        .map_err(|_| StoreError::RepoName)?;
    // Lowercase only, as GitHub writes it, so the key matches the JSON.
    let sha_ok = result.sha.len() == 40
        && result
            .sha
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'));
    if !sha_ok {
        return Err(StoreError::Sha);
    }
    let json = serde_json::to_vec(result)?;
    let mut writer = brotli::CompressorWriter::new(Vec::new(), 64 * 1024, QUALITY, WINDOW);
    writer.write_all(&json)?;
    // Ends the stream. Writing to a Vec cannot fail.
    let body = writer.into_inner();
    if body.len() > max_stored_bytes {
        return Err(StoreError::TooLarge(body.len()));
    }
    Ok(Encoded {
        repo,
        sha: result.sha.clone(),
        analyzer_version: result.analyzer_version.clone(),
        body,
        raw_size: json.len(),
        summary: Summary::of(result),
        thumbnail: thumbnail_json(result)?,
        preview: None,
    })
}

/// The thumbnail of a result, as stored.
pub fn thumbnail_json(result: &AnalysisResult) -> Result<String, serde_json::Error> {
    serde_json::to_string(&thumbnail::of(result))
}

/// The JSON of a stored body, for a client that does not accept brotli.
pub fn decompress(body: &[u8]) -> Result<Vec<u8>, std::io::Error> {
    let mut json = Vec::new();
    brotli::Decompressor::new(body, 64 * 1024).read_to_end(&mut json)?;
    Ok(json)
}

/// When the commit of a result was made, and when its city was asked for,
/// as RFC 3339 text. An unknown date counts as now.
#[derive(Debug, Clone, Copy, Default)]
pub struct Dates<'a> {
    pub committed_at: Option<&'a str>,
    pub requested_at: Option<&'a str>,
}

/// Stores a result, replacing the one of the same commit and analyzer
/// version, then applies the retention to its repository: for each commit,
/// only the result of the highest analyzer version is kept, and only the
/// commits asked for last, this one always among them. Returns how many
/// results the retention removed.
pub async fn save(pool: &PgPool, encoded: &Encoded, dates: Dates<'_>) -> Result<u64, StoreError> {
    let mut tx = pool.begin().await?;
    let removed = save_in(&mut tx, encoded, dates).await?;
    tx.commit().await?;
    Ok(removed)
}

/// [`save`] within a transaction the caller commits, after writing what goes
/// with the city. It locks the repository's row first.
pub async fn save_in(
    tx: &mut PgConnection,
    encoded: &Encoded,
    dates: Dates<'_>,
) -> Result<u64, StoreError> {
    // The upsert locks the repository's row, so writes to one repository
    // are applied one at a time.
    let repo_id = sqlx::query_scalar!(
        r#"
        INSERT INTO repos (owner, name) VALUES ($1, $2)
        ON CONFLICT (lower(owner), lower(name))
        DO UPDATE SET owner = EXCLUDED.owner, name = EXCLUDED.name
        RETURNING id
        "#,
        encoded.repo.owner(),
        encoded.repo.name(),
    )
    .fetch_one(&mut *tx)
    .await?;
    // The clock, not the start of the transaction, which may be older than
    // a write that took the lock first.
    sqlx::query!(
        r#"
        INSERT INTO results
            (repo_id, sha, analyzer_version, format_version, body, raw_size, stored_size,
             created_at, committed_at, requested_at,
             preview, file_count, island_count, layer_count, thumbnail)
        VALUES ($1, $2, $3, $4, $5, $6, $7, clock_timestamp(),
                COALESCE($8::text::timestamptz, clock_timestamp()),
                COALESCE($9::text::timestamptz, clock_timestamp()),
                $10, $11, $12, $13, $14)
        ON CONFLICT (repo_id, sha, analyzer_version) DO UPDATE SET
            format_version = EXCLUDED.format_version,
            body = EXCLUDED.body,
            raw_size = EXCLUDED.raw_size,
            stored_size = EXCLUDED.stored_size,
            preview = EXCLUDED.preview,
            file_count = EXCLUDED.file_count,
            island_count = EXCLUDED.island_count,
            layer_count = EXCLUDED.layer_count,
            thumbnail = EXCLUDED.thumbnail,
            created_at = EXCLUDED.created_at,
            -- An unknown date never replaces a known one.
            committed_at = COALESCE($8::text::timestamptz, results.committed_at),
            requested_at = EXCLUDED.requested_at
        "#,
        repo_id,
        encoded.sha,
        encoded.analyzer_version,
        format_version(),
        encoded.body,
        size(encoded.raw_size),
        size(encoded.body.len()),
        dates.committed_at,
        dates.requested_at,
        encoded.preview,
        count(encoded.summary.files),
        count(encoded.summary.islands),
        count(encoded.summary.layers),
        encoded.thumbnail,
    )
    .execute(&mut *tx)
    .await?;
    // An older analyzer that finishes after a newer one, as during a
    // deployment, loses to it whatever the order of the writes. The commit
    // just written is kept even when others were asked for later, so a
    // save never removes the city it stores.
    let removed = sqlx::query_as!(
        Removed,
        r#"
        DELETE FROM results
        WHERE repo_id = $1
          AND (format_version <> $2 OR id NOT IN (
              SELECT id FROM (
                  SELECT DISTINCT ON (sha) id, sha, requested_at, created_at
                  FROM results
                  WHERE repo_id = $1 AND format_version = $2
                  ORDER BY sha, string_to_array(analyzer_version, '.')::int[] DESC,
                           created_at DESC, id DESC
              ) AS newest
              ORDER BY (sha = $4) DESC, requested_at DESC, created_at DESC, id DESC
              -- The setting within its bounds, as the admin saves it.
              LIMIT COALESCE((
                  SELECT GREATEST(1, LEAST(floor(value::numeric), 10))::bigint
                  FROM settings
                  WHERE key = 'results_kept_per_repo' AND jsonb_typeof(value) = 'number'
              ), $3)
          ))
        RETURNING sha, format_version <> $2 AS "outdated!"
        "#,
        repo_id,
        format_version(),
        DEFAULT_KEPT_PER_REPO,
        encoded.sha,
    )
    .fetch_all(&mut *tx)
    .await?;
    record_removed(tx, repo_id, &encoded.repo, &removed).await?;
    Ok(u64::try_from(removed.len()).unwrap_or(u64::MAX))
}

/// Writes an audit line for each commit no longer stored at all once
/// `removed` went: another analyzer's result of the same commit is a
/// replacement, not a removal.
async fn record_removed(
    tx: &mut PgConnection,
    repo_id: i64,
    repo: &RepoName,
    removed: &[Removed],
) -> Result<(), sqlx::Error> {
    if removed.is_empty() {
        return Ok(());
    }
    let shas: Vec<String> = removed.iter().map(|row| row.sha.clone()).collect();
    let gone = sqlx::query_scalar!(
        r#"
        SELECT DISTINCT removed.sha AS "sha!" FROM unnest($2::text[]) AS removed(sha)
        WHERE NOT EXISTS (
            SELECT 1 FROM results WHERE repo_id = $1 AND results.sha = removed.sha
        )
        ORDER BY 1
        "#,
        repo_id,
        &shas,
    )
    .fetch_all(&mut *tx)
    .await?;
    if gone.is_empty() {
        return Ok(());
    }
    let limit = sqlx::query_scalar!(
        r#"
        -- The setting within its bounds, as the admin saves it.
        SELECT COALESCE((
            SELECT GREATEST(1, LEAST(floor(value::numeric), 10))::bigint
            FROM settings
            WHERE key = 'results_kept_per_repo' AND jsonb_typeof(value) = 'number'
        ), $1) AS "limit!"
        "#,
        DEFAULT_KEPT_PER_REPO,
    )
    .fetch_one(&mut *tx)
    .await?;
    for sha in gone {
        // Only results of an older format: the format changed, the limit
        // did nothing.
        let outdated = removed
            .iter()
            .filter(|row| row.sha == sha)
            .all(|row| row.outdated);
        let detail = if outdated {
            "older result format".to_owned()
        } else {
            format!("limit {limit}")
        };
        let short = sha.get(..7).unwrap_or(&sha);
        let target = format!("{}/{} · {short}", repo.owner(), repo.name());
        audit::record(
            tx,
            &audit::Change {
                action: audit::action::OLD_COMMIT_REMOVED,
                target: Some(&target),
                before: Some("Stored"),
                after: Some("deleted"),
                detail: Some(&detail),
                ..audit::Change::default()
            },
        )
        .await?;
    }
    Ok(())
}

/// A stored result, its body still compressed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Stored {
    pub sha: String,
    pub analyzer_version: String,
    pub body: Vec<u8>,
}

/// The result of this commit by the running analyzer, or by a newer one
/// (the highest), if any: after a rollback, the newer city still counts.
pub async fn find(pool: &PgPool, repo: &RepoName, sha: &str) -> Result<Option<Stored>, StoreError> {
    let stored = sqlx::query_as!(
        Stored,
        r#"
        SELECT results.sha, results.analyzer_version, results.body
        FROM results JOIN repos ON repos.id = results.repo_id
        WHERE lower(repos.owner) = lower($1) AND lower(repos.name) = lower($2)
          AND results.sha = lower($3)
          AND string_to_array(results.analyzer_version, '.')::int[]
              >= string_to_array($4, '.')::int[]
          AND results.format_version = $5
        ORDER BY string_to_array(results.analyzer_version, '.')::int[] DESC
        LIMIT 1
        "#,
        repo.owner(),
        repo.name(),
        sha,
        analyzer::ANALYZER_VERSION,
        format_version(),
    )
    .fetch_optional(pool)
    .await?;
    Ok(stored)
}

/// Whether this commit has a result by the running analyzer or a newer
/// one, without reading its body.
pub async fn exists(
    executor: impl PgExecutor<'_>,
    repo: &RepoName,
    sha: &str,
) -> Result<bool, StoreError> {
    let exists = sqlx::query_scalar!(
        r#"
        SELECT EXISTS (
            SELECT 1
            FROM results JOIN repos ON repos.id = results.repo_id
            WHERE lower(repos.owner) = lower($1) AND lower(repos.name) = lower($2)
              AND results.sha = lower($3)
              AND string_to_array(results.analyzer_version, '.')::int[]
                  >= string_to_array($4, '.')::int[]
              AND results.format_version = $5
        ) AS "exists!"
        "#,
        repo.owner(),
        repo.name(),
        sha,
        analyzer::ANALYZER_VERSION,
        format_version(),
    )
    .fetch_one(executor)
    .await?;
    Ok(exists)
}

/// The result of the commit asked for last of a repository the web app can read,
/// whatever its analyzer version: an older city to show while offering to
/// rebuild it.
pub async fn latest(pool: &PgPool, repo: &RepoName) -> Result<Option<Stored>, StoreError> {
    let stored = sqlx::query_as!(
        Stored,
        r#"
        SELECT results.sha, results.analyzer_version, results.body
        FROM results JOIN repos ON repos.id = results.repo_id
        WHERE lower(repos.owner) = lower($1) AND lower(repos.name) = lower($2)
          AND results.format_version = $3
        ORDER BY results.requested_at DESC,
                 string_to_array(results.analyzer_version, '.')::int[] DESC,
                 results.created_at DESC, results.id DESC
        LIMIT 1
        "#,
        repo.owner(),
        repo.name(),
        format_version(),
    )
    .fetch_optional(pool)
    .await?;
    Ok(stored)
}

/// The result of this commit the web app can read, by the highest analyzer
/// kept for it, however old: a shared link names a commit, not an analyzer,
/// and must keep opening after the analyzer changes.
pub async fn at(pool: &PgPool, repo: &RepoName, sha: &str) -> Result<Option<Stored>, StoreError> {
    let stored = sqlx::query_as!(
        Stored,
        r#"
        SELECT results.sha, results.analyzer_version, results.body
        FROM results JOIN repos ON repos.id = results.repo_id
        WHERE lower(repos.owner) = lower($1) AND lower(repos.name) = lower($2)
          AND results.sha = lower($3)
          AND results.format_version = $4
        ORDER BY string_to_array(results.analyzer_version, '.')::int[] DESC,
                 results.created_at DESC, results.id DESC
        LIMIT 1
        "#,
        repo.owner(),
        repo.name(),
        sha,
        format_version(),
    )
    .fetch_optional(pool)
    .await?;
    Ok(stored)
}

/// What [`latest`] would serve, without its body.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Built {
    pub sha: String,
    pub analyzer_version: String,
    /// When the result was stored, RFC 3339, UTC.
    pub built_at: String,
    /// Whether its analyzer is older than the running one.
    pub outdated: bool,
}

/// The city [`latest`] would serve, without reading its body.
pub async fn latest_built(pool: &PgPool, repo: &RepoName) -> Result<Option<Built>, StoreError> {
    let built = sqlx::query_as!(
        Built,
        r#"
        SELECT results.sha, results.analyzer_version,
               to_char(results.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
                   AS "built_at!",
               string_to_array(results.analyzer_version, '.')::int[]
                   < string_to_array($4, '.')::int[] AS "outdated!"
        FROM results JOIN repos ON repos.id = results.repo_id
        WHERE lower(repos.owner) = lower($1) AND lower(repos.name) = lower($2)
          AND results.format_version = $3
        ORDER BY results.requested_at DESC,
                 string_to_array(results.analyzer_version, '.')::int[] DESC,
                 results.created_at DESC, results.id DESC
        LIMIT 1
        "#,
        repo.owner(),
        repo.name(),
        format_version(),
        analyzer::ANALYZER_VERSION,
    )
    .fetch_optional(pool)
    .await?;
    Ok(built)
}

/// What a repository's page tells the networks of a city: its commit and
/// its numbers, `None` for those of a result stored before they were.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Shown {
    /// The repository as GitHub spelled it when it was last stored.
    pub repo: RepoName,
    pub sha: String,
    pub summary: Option<Summary>,
}

#[derive(Debug)]
struct ShownRow {
    owner: String,
    name: String,
    sha: String,
    file_count: Option<i64>,
    island_count: Option<i64>,
    layer_count: Option<i64>,
}

impl ShownRow {
    /// `None` for a name GitHub would not give, never stored.
    fn shown(self) -> Option<Shown> {
        let repo = RepoName::parse(&format!("{}/{}", self.owner, self.name)).ok()?;
        let row = self;
        let number = |count: Option<i64>| count.and_then(|count| u64::try_from(count).ok());
        let summary = match (
            number(row.file_count),
            number(row.island_count),
            number(row.layer_count),
        ) {
            (Some(files), Some(islands), Some(layers)) => Some(Summary {
                files,
                islands,
                layers,
            }),
            _ => None,
        };
        Some(Shown {
            repo,
            sha: row.sha,
            summary,
        })
    }
}

/// What [`latest`] would serve, as its page shows it, without its body.
pub async fn latest_shown(pool: &PgPool, repo: &RepoName) -> Result<Option<Shown>, StoreError> {
    let row = sqlx::query_as!(
        ShownRow,
        r#"
        SELECT repos.owner, repos.name,
               results.sha, results.file_count, results.island_count, results.layer_count
        FROM results JOIN repos ON repos.id = results.repo_id
        WHERE lower(repos.owner) = lower($1) AND lower(repos.name) = lower($2)
          AND results.format_version = $3
        ORDER BY results.requested_at DESC,
                 string_to_array(results.analyzer_version, '.')::int[] DESC,
                 results.created_at DESC, results.id DESC
        LIMIT 1
        "#,
        repo.owner(),
        repo.name(),
        format_version(),
    )
    .fetch_optional(pool)
    .await?;
    Ok(row.and_then(ShownRow::shown))
}

/// What [`at`] would serve, as its page shows it, without its body.
pub async fn shown_at(
    pool: &PgPool,
    repo: &RepoName,
    sha: &str,
) -> Result<Option<Shown>, StoreError> {
    let row = sqlx::query_as!(
        ShownRow,
        r#"
        SELECT repos.owner, repos.name,
               results.sha, results.file_count, results.island_count, results.layer_count
        FROM results JOIN repos ON repos.id = results.repo_id
        WHERE lower(repos.owner) = lower($1) AND lower(repos.name) = lower($2)
          AND results.sha = lower($3)
          AND results.format_version = $4
        ORDER BY string_to_array(results.analyzer_version, '.')::int[] DESC,
                 results.created_at DESC, results.id DESC
        LIMIT 1
        "#,
        repo.owner(),
        repo.name(),
        sha,
        format_version(),
    )
    .fetch_optional(pool)
    .await?;
    Ok(row.and_then(ShownRow::shown))
}

/// The social preview of the result [`at`] would serve: `preview` is
/// `None` when it was never drawn, and empty when it cannot be.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Preview {
    pub id: i64,
    pub analyzer_version: String,
    pub preview: Option<Vec<u8>>,
}

pub async fn preview_at(
    pool: &PgPool,
    repo: &RepoName,
    sha: &str,
) -> Result<Option<Preview>, StoreError> {
    let preview = sqlx::query_as!(
        Preview,
        r#"
        SELECT results.id, results.analyzer_version, results.preview
        FROM results JOIN repos ON repos.id = results.repo_id
        WHERE lower(repos.owner) = lower($1) AND lower(repos.name) = lower($2)
          AND results.sha = lower($3)
          AND results.format_version = $4
        ORDER BY string_to_array(results.analyzer_version, '.')::int[] DESC,
                 results.created_at DESC, results.id DESC
        LIMIT 1
        "#,
        repo.owner(),
        repo.name(),
        sha,
        format_version(),
    )
    .fetch_optional(pool)
    .await?;
    Ok(preview)
}

/// The body of one stored result, by its id.
pub async fn body(pool: &PgPool, id: i64) -> Result<Option<Vec<u8>>, StoreError> {
    let body = sqlx::query_scalar!("SELECT body FROM results WHERE id = $1", id)
        .fetch_optional(pool)
        .await?;
    Ok(body)
}

/// What is stored for one result's preview: `None` when the result is
/// gone, `Some(None)` when it was never drawn, an empty PNG when it cannot
/// be.
pub async fn preview_of(pool: &PgPool, id: i64) -> Result<Option<Option<Vec<u8>>>, StoreError> {
    let preview = sqlx::query_scalar!("SELECT preview FROM results WHERE id = $1", id)
        .fetch_optional(pool)
        .await?;
    Ok(preview)
}

/// Stores the preview drawn late for one result, with the numbers its page
/// quotes, unless one is stored already: a city saved again meanwhile keeps
/// its own. Returns whether it was stored.
pub async fn store_preview(
    pool: &PgPool,
    id: i64,
    preview: &[u8],
    summary: Summary,
) -> Result<bool, StoreError> {
    let updated = sqlx::query!(
        r#"
        UPDATE results
        SET preview = $2, file_count = $3, island_count = $4, layer_count = $5
        WHERE id = $1 AND preview IS NULL
        "#,
        id,
        preview,
        count(summary.files),
        count(summary.islands),
        count(summary.layers),
    )
    .execute(pool)
    .await?
    .rows_affected();
    Ok(updated > 0)
}

/// Marks a result whose preview cannot be drawn with an empty one, so it is
/// not tried again until the city is saved again.
pub async fn mark_undrawable(pool: &PgPool, id: i64) -> Result<(), StoreError> {
    sqlx::query!(
        "UPDATE results SET preview = ''::bytea WHERE id = $1 AND preview IS NULL",
        id,
    )
    .execute(pool)
    .await?;
    Ok(())
}

/// A stored thumbnail, and the count of files beside it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredThumbnail {
    /// As JSON: `None` when it was never worked out, empty when it cannot be.
    pub thumbnail: Option<String>,
    pub files: Option<i64>,
}

/// What is stored for one result's thumbnail; `None` when the result is
/// gone.
pub async fn thumbnail_of(pool: &PgPool, id: i64) -> Result<Option<StoredThumbnail>, StoreError> {
    let stored = sqlx::query_as!(
        StoredThumbnail,
        "SELECT thumbnail, file_count AS files FROM results WHERE id = $1",
        id
    )
    .fetch_optional(pool)
    .await?;
    Ok(stored)
}

/// Stores the thumbnail worked out late for one result, with its count of
/// files, unless one is stored already; an empty one marks a result that
/// has none to give.
pub async fn store_thumbnail(
    pool: &PgPool,
    id: i64,
    thumbnail: &str,
    files: Option<i64>,
) -> Result<(), StoreError> {
    sqlx::query!(
        r#"
        UPDATE results SET thumbnail = $2, file_count = COALESCE(file_count, $3)
        WHERE id = $1 AND thumbnail IS NULL
        "#,
        id,
        thumbnail,
        files,
    )
    .execute(pool)
    .await?;
    Ok(())
}

/// What the stored results weigh.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Usage {
    pub results: i64,
    /// Compressed bytes of all results.
    pub stored_bytes: i64,
    /// Everything the database takes on disk, indexes and overhead included.
    pub database_bytes: i64,
}

pub async fn usage(pool: &PgPool) -> Result<Usage, StoreError> {
    let usage = sqlx::query_as!(
        Usage,
        r#"
        SELECT
            count(*) AS "results!",
            coalesce(sum(stored_size), 0)::bigint AS "stored_bytes!",
            pg_database_size(current_database()) AS "database_bytes!"
        FROM results
        "#,
    )
    .fetch_one(pool)
    .await?;
    Ok(usage)
}

const _: () = assert!(FORMAT_VERSION <= i32::MAX as u32);

fn format_version() -> i32 {
    FORMAT_VERSION as i32
}

fn count(count: u64) -> i64 {
    i64::try_from(count).unwrap_or(i64::MAX)
}

fn size(bytes: usize) -> i64 {
    // A result is held in memory, so its size is far below i64::MAX.
    i64::try_from(bytes).unwrap_or(i64::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> AnalysisResult {
        serde_json::from_str(include_str!(
            "../../../../web/src/data/generated/sample-result.json"
        ))
        .unwrap()
    }

    /// The database compares versions as numbers and refuses any other form.
    #[test]
    fn the_analyzer_version_reads_as_numbers() {
        let parts: Vec<&str> = analyzer::ANALYZER_VERSION.split('.').collect();
        assert!((1..=4).contains(&parts.len()));
        for part in parts {
            assert!((1..=9).contains(&part.len()), "{part}");
            assert!(part.bytes().all(|byte| byte.is_ascii_digit()), "{part}");
        }
    }

    #[test]
    fn a_result_survives_encoding() {
        let result = sample();
        let encoded = encode(&result).unwrap();
        assert!(encoded.stored_size() < encoded.raw_size());
        let json = decompress(&encoded.body).unwrap();
        assert_eq!(json.len(), encoded.raw_size());
        let decoded: AnalysisResult = serde_json::from_slice(&json).unwrap();
        assert_eq!(decoded, result);
    }

    #[test]
    fn debug_shows_sizes_not_the_body() {
        let encoded = encode(&sample()).unwrap();
        let debug = format!("{encoded:?}");
        assert!(debug.contains(&format!("stored_size: {}", encoded.stored_size())));
        assert!(!debug.contains("body"));
    }

    #[test]
    fn an_invalid_result_is_refused() {
        let mut result = sample();
        result.format_version = FORMAT_VERSION - 1;
        assert!(matches!(encode(&result), Err(StoreError::Invalid(_))));
    }

    #[test]
    fn a_result_must_name_a_github_repository() {
        let mut result = sample();
        result.repo.owner = "not an owner".into();
        assert!(matches!(encode(&result), Err(StoreError::RepoName)));
    }

    #[test]
    fn a_result_must_name_a_lowercase_commit_sha() {
        for sha in ["", "abc123", &"G".repeat(40), &"A".repeat(40)] {
            let mut result = sample();
            result.sha = sha.to_owned();
            assert!(matches!(encode(&result), Err(StoreError::Sha)), "{sha}");
        }
    }

    #[test]
    fn a_result_too_large_once_compressed_is_refused() {
        let result = sample();
        let size = encode(&result).unwrap().stored_size();
        assert!(encode_within(&result, size).is_ok());
        assert!(matches!(
            encode_within(&result, size - 1),
            Err(StoreError::TooLarge(actual)) if actual == size
        ));
    }
}
