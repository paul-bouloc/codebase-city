//! The stored cities as the admin sees them, and what the admin does to
//! them: feature them in the gallery and order them, hide them from it,
//! purge them. Each change is written with its line of the audit log, in
//! one transaction. A city is a repository with at least one stored result.

use sqlx::{PgConnection, PgPool};

use super::audit::{self, Change, Person, contains};
use super::views;
use crate::github::RepoName;
use crate::queue::AnalysisId;

/// Rows a page holds.
pub const PAGE_SIZE: i64 = 25;
/// Most cities an order of featured ones holds.
pub const MAX_FEATURED: usize = 100;

/// Codes of the actions on cities, in the audit log.
pub mod action {
    pub const CITY_FEATURED: &str = "city_featured";
    pub const CITY_UNFEATURED: &str = "city_unfeatured";
    pub const FEATURED_ORDER_CHANGED: &str = "featured_order_changed";
    pub const CITY_HIDDEN: &str = "city_hidden";
    pub const CITY_SHOWN: &str = "city_shown";
    pub const CITY_PURGED: &str = "city_purged";
    pub const CITY_REBUILT: &str = "city_rebuilt";
}

/// Which cities a list shows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Shown {
    All,
    Featured,
    Hidden,
}

impl Shown {
    pub fn parse(code: &str) -> Option<Self> {
        Some(match code {
            "all" => Self::All,
            "featured" => Self::Featured,
            "hidden" => Self::Hidden,
            _ => return None,
        })
    }

    fn code(self) -> &'static str {
        match self {
            Self::All => "all",
            Self::Featured => "featured",
            Self::Hidden => "hidden",
        }
    }
}

/// Which page of cities to list.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Filter {
    pub shown: Shown,
    /// Part of `owner/name`, any case.
    pub search: Option<String>,
    /// From 1.
    pub page: i64,
}

/// A stored commit of a city.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Commit {
    pub sha: String,
    /// RFC 3339, UTC.
    pub committed_at: String,
    /// Its results and their previews, every analyzer's.
    pub bytes: i64,
}

/// A city as a row of the admin's list.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Row {
    pub owner: String,
    pub name: String,
    /// The one served first, then the older ones.
    pub commits: Vec<Commit>,
    pub bytes: i64,
    /// Over the last 30 UTC days, today included.
    pub views: i64,
    /// RFC 3339, UTC.
    pub last_viewed_at: Option<String>,
    pub featured_rank: Option<i32>,
    pub hidden: bool,
}

/// A page of cities.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Page {
    /// Cities that match the filter, on every page.
    pub total: i64,
    /// The page given, from 1: the last one when asked for one past it.
    pub page: i64,
    pub rows: Vec<Row>,
    /// Every stored city, whatever the filter, and what they weigh.
    pub cities: i64,
    pub bytes: i64,
}

/// The columns [`list`] reads, before its commits are put together.
struct Flat {
    owner: String,
    name: String,
    shas: Vec<String>,
    dates: Vec<String>,
    sizes: Vec<i64>,
    bytes: i64,
    views: i64,
    last_viewed_at: Option<String>,
    featured_rank: Option<i32>,
    hidden: bool,
}

impl From<Flat> for Row {
    fn from(flat: Flat) -> Self {
        let commits = flat
            .shas
            .into_iter()
            .zip(flat.dates)
            .zip(flat.sizes)
            .map(|((sha, committed_at), bytes)| Commit {
                sha,
                committed_at,
                bytes,
            })
            .collect();
        Self {
            owner: flat.owner,
            name: flat.name,
            commits,
            bytes: flat.bytes,
            views: flat.views,
            last_viewed_at: flat.last_viewed_at,
            featured_rank: flat.featured_rank,
            hidden: flat.hidden,
        }
    }
}

/// The page of cities that match `filter`, the most viewed first.
pub async fn list(pool: &PgPool, filter: &Filter) -> Result<Page, sqlx::Error> {
    let search = filter
        .search
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(contains);
    // One snapshot: the totals agree with the rows.
    let mut tx = pool.begin().await?;
    sqlx::query!("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        .execute(&mut *tx)
        .await?;
    let totals = sqlx::query!(
        r#"
        SELECT
            count(*) FILTER (
                WHERE CASE $1::text
                    WHEN 'featured' THEN repos.featured_rank IS NOT NULL
                    WHEN 'hidden' THEN repos.hidden
                    ELSE true
                END
                AND ($2::text IS NULL OR repos.owner || '/' || repos.name ILIKE $2)
            ) AS "total!",
            count(*) AS "cities!",
            COALESCE(sum(stored.bytes), 0)::bigint AS "bytes!"
        FROM repos
        JOIN (
            SELECT repo_id,
                   sum(stored_size + COALESCE(octet_length(preview), 0)) AS bytes
            FROM results GROUP BY repo_id
        ) AS stored ON stored.repo_id = repos.id
        "#,
        filter.shown.code(),
        search,
    )
    .fetch_one(&mut *tx)
    .await?;
    let last = ((totals.total + PAGE_SIZE - 1) / PAGE_SIZE).max(1);
    let page = filter.page.clamp(1, last);
    let rows = sqlx::query_as!(
        Flat,
        r#"
        WITH commits AS (
            SELECT repo_id, sha,
                   sum(stored_size + COALESCE(octet_length(preview), 0))::bigint AS bytes,
                   max(committed_at) AS committed_at,
                   max(requested_at) AS requested_at
            FROM results GROUP BY repo_id, sha
        ), cities AS (
            SELECT
                repos.id, repos.owner, repos.name, repos.featured_rank, repos.hidden,
                repos.last_viewed_at,
                array_agg(commits.sha ORDER BY commits.requested_at DESC, commits.sha)
                    AS shas,
                array_agg(
                    to_char(commits.committed_at AT TIME ZONE 'UTC',
                            'YYYY-MM-DD"T"HH24:MI:SS"Z"')
                    ORDER BY commits.requested_at DESC, commits.sha
                ) AS dates,
                array_agg(commits.bytes ORDER BY commits.requested_at DESC, commits.sha)
                    AS sizes,
                sum(commits.bytes)::bigint AS bytes,
                COALESCE((
                    SELECT sum(views) FROM repo_views
                    WHERE repo_views.repo_id = repos.id
                      AND repo_views.day > (now() AT TIME ZONE 'UTC')::date - $5::int
                ), 0)::bigint AS views
            FROM repos JOIN commits ON commits.repo_id = repos.id
            GROUP BY repos.id
        )
        SELECT
            owner AS "owner!", name AS "name!",
            shas AS "shas!", dates AS "dates!", sizes AS "sizes!",
            bytes AS "bytes!", views AS "views!",
            to_char(last_viewed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
                AS "last_viewed_at?",
            featured_rank AS "featured_rank?", hidden AS "hidden!"
        FROM cities
        WHERE CASE $1::text
                WHEN 'featured' THEN featured_rank IS NOT NULL
                WHEN 'hidden' THEN hidden
                ELSE true
            END
          AND ($2::text IS NULL OR owner || '/' || name ILIKE $2)
        ORDER BY views DESC, lower(owner), lower(name), id
        LIMIT $3 OFFSET $4
        "#,
        filter.shown.code(),
        search,
        PAGE_SIZE,
        (page - 1) * PAGE_SIZE,
        views::KEPT_DAYS,
    )
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Page {
        total: totals.total,
        page,
        rows: rows.into_iter().map(Row::from).collect(),
        cities: totals.cities,
        bytes: totals.bytes,
    })
}

/// A featured city.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Featured {
    pub owner: String,
    pub name: String,
    pub rank: i32,
}

impl Featured {
    fn full_name(&self) -> String {
        format!("{}/{}", self.owner, self.name)
    }
}

/// The featured cities, in their order.
pub async fn featured(conn: &mut PgConnection) -> Result<Vec<Featured>, sqlx::Error> {
    sqlx::query_as!(
        Featured,
        r#"
        SELECT owner, name, featured_rank AS "rank!"
        FROM repos WHERE featured_rank IS NOT NULL
        ORDER BY featured_rank
        "#,
    )
    .fetch_all(conn)
    .await
}

/// Whether `repo` has a stored city, in any format: one of an older format
/// is still listed, and still rebuilt.
pub async fn stored(pool: &PgPool, repo: &RepoName) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar!(
        r#"
        SELECT EXISTS (
            SELECT 1 FROM results JOIN repos ON repos.id = results.repo_id
            WHERE lower(repos.owner) = lower($1) AND lower(repos.name) = lower($2)
        ) AS "stored!"
        "#,
        repo.owner(),
        repo.name(),
    )
    .fetch_one(pool)
    .await
}

/// What an action on a city did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Acted<T> {
    /// No city has this name.
    Unknown,
    Done(T),
}

/// The city of `repo`, locked until the transaction ends: its id, and its
/// name as stored; none without a stored result. The results are looked at
/// once the row is locked, in a statement of their own: one that waited for
/// a purge sees what the purge left, not what was there before it.
async fn lock(
    conn: &mut PgConnection,
    repo: &RepoName,
) -> Result<Option<(i64, String)>, sqlx::Error> {
    let row = sqlx::query!(
        r#"
        SELECT id, owner || '/' || name AS "full_name!"
        FROM repos
        WHERE lower(owner) = lower($1) AND lower(name) = lower($2)
        FOR UPDATE
        "#,
        repo.owner(),
        repo.name(),
    )
    .fetch_optional(&mut *conn)
    .await?;
    let Some(row) = row else {
        return Ok(None);
    };
    let stored = sqlx::query_scalar!(
        r#"SELECT EXISTS (SELECT 1 FROM results WHERE repo_id = $1) AS "stored!""#,
        row.id,
    )
    .fetch_one(conn)
    .await?;
    Ok(stored.then_some((row.id, row.full_name)))
}

/// The featured cities as the audit log lists them.
fn names(featured: &[Featured]) -> String {
    if featured.is_empty() {
        return "none".to_owned();
    }
    featured
        .iter()
        .map(Featured::full_name)
        .collect::<Vec<_>>()
        .join(", ")
}

/// Makes `order` the featured cities, first to last: a city left out is no
/// longer featured. A line of the audit log for each city added or removed,
/// and one more when the others changed places. Every name must be a stored
/// city, once; the order as it is then.
pub async fn set_featured(
    pool: &PgPool,
    actor: Person<'_>,
    order: &[RepoName],
) -> Result<Acted<Vec<Featured>>, sqlx::Error> {
    let mut tx = pool.begin().await?;
    // Changes of the order wait for one another.
    sqlx::query!("SELECT pg_advisory_xact_lock(hashtext('featured_order'))")
        .execute(&mut *tx)
        .await?;
    let before = featured(&mut tx).await?;
    let mut ids = Vec::with_capacity(order.len());
    for repo in order {
        let Some((id, _)) = lock(&mut tx, repo).await? else {
            return Ok(Acted::Unknown);
        };
        ids.push(id);
    }
    sqlx::query!(
        r#"
        UPDATE repos SET featured_rank = NULL
        WHERE featured_rank IS NOT NULL AND NOT id = ANY($1)
        "#,
        &ids,
    )
    .execute(&mut *tx)
    .await?;
    sqlx::query!(
        r#"
        UPDATE repos SET featured_rank = ordered.rank::int
        FROM unnest($1::bigint[]) WITH ORDINALITY AS ordered(id, rank)
        WHERE repos.id = ordered.id
        "#,
        &ids,
    )
    .execute(&mut *tx)
    .await?;
    let after = featured(&mut tx).await?;
    record_featured(&mut tx, actor, &before, &after).await?;
    tx.commit().await?;
    Ok(Acted::Done(after))
}

async fn record_featured(
    tx: &mut PgConnection,
    actor: Person<'_>,
    before: &[Featured],
    after: &[Featured],
) -> Result<(), sqlx::Error> {
    let was = |city: &Featured| before.iter().any(|old| old.full_name() == city.full_name());
    let is = |city: &Featured| after.iter().any(|new| new.full_name() == city.full_name());
    for city in after.iter().filter(|city| !was(city)) {
        let rank = format!("#{}", city.rank);
        audit::record(
            tx,
            &Change {
                actor: Some(actor),
                action: action::CITY_FEATURED,
                target: Some(&city.full_name()),
                after: Some(&rank),
                ..Change::default()
            },
        )
        .await?;
    }
    for city in before.iter().filter(|city| !is(city)) {
        let rank = format!("#{}", city.rank);
        audit::record(
            tx,
            &Change {
                actor: Some(actor),
                action: action::CITY_UNFEATURED,
                target: Some(&city.full_name()),
                before: Some(&rank),
                ..Change::default()
            },
        )
        .await?;
    }
    // The cities featured before and after, each time in their order.
    let kept_before: Vec<String> = before
        .iter()
        .filter(|city| is(city))
        .map(Featured::full_name)
        .collect();
    let kept_after: Vec<String> = after
        .iter()
        .filter(|city| was(city))
        .map(Featured::full_name)
        .collect();
    if kept_before != kept_after {
        audit::record(
            tx,
            &Change {
                actor: Some(actor),
                action: action::FEATURED_ORDER_CHANGED,
                target: Some("featured order"),
                before: Some(&names(before)),
                after: Some(&names(after)),
                ..Change::default()
            },
        )
        .await?;
    }
    Ok(())
}

/// Hides a city from the gallery or shows it again. Its line of the audit
/// log only when it changes. Whether it is hidden now.
pub async fn set_hidden(
    pool: &PgPool,
    actor: Person<'_>,
    repo: &RepoName,
    hidden: bool,
) -> Result<Acted<bool>, sqlx::Error> {
    let mut tx = pool.begin().await?;
    let Some((id, full_name)) = lock(&mut tx, repo).await? else {
        return Ok(Acted::Unknown);
    };
    let was = sqlx::query_scalar!("SELECT hidden FROM repos WHERE id = $1", id)
        .fetch_one(&mut *tx)
        .await?;
    if was != hidden {
        sqlx::query!("UPDATE repos SET hidden = $2 WHERE id = $1", id, hidden)
            .execute(&mut *tx)
            .await?;
        let (action, before, after) = if hidden {
            (action::CITY_HIDDEN, "Shown", "Hidden")
        } else {
            (action::CITY_SHOWN, "Hidden", "Shown")
        };
        audit::record(
            &mut tx,
            &Change {
                actor: Some(actor),
                action,
                target: Some(&full_name),
                before: Some(before),
                after: Some(after),
                ..Change::default()
            },
        )
        .await?;
    }
    tx.commit().await?;
    Ok(Acted::Done(hidden))
}

/// What to purge of a city.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Purge {
    /// One stored commit, in lower case: the whole city when it is its only one.
    Commit(String),
    Repository,
}

/// What a purge removed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Purged {
    pub bytes: i64,
    /// Whether the whole city went, not one of its commits.
    pub whole: bool,
}

/// Purges a commit of a city, or the whole city: its results, and with the
/// whole city its views and its rank among the featured ones (the next ones
/// move up). The repository's analyses stay, its history, and so does its
/// hiding: a city hidden then purged stays out of the gallery once rebuilt.
/// Done with nothing when the city is stored, but not the commit asked for.
pub async fn purge(
    pool: &PgPool,
    actor: Person<'_>,
    repo: &RepoName,
    what: &Purge,
) -> Result<Acted<Option<Purged>>, sqlx::Error> {
    let mut tx = pool.begin().await?;
    // Any purge may take the whole city, and with it a rank among the
    // featured: it waits for the changes of the order, and decides what it
    // takes in the same transaction.
    sqlx::query!("SELECT pg_advisory_xact_lock(hashtext('featured_order'))")
        .execute(&mut *tx)
        .await?;
    let Some((id, full_name)) = lock(&mut tx, repo).await? else {
        return Ok(Acted::Unknown);
    };
    let commit = match what {
        Purge::Commit(sha) => {
            let commits = sqlx::query!(
                r#"
                SELECT count(DISTINCT sha) AS "count!",
                       bool_or(sha = $2) AS "stored!"
                FROM results WHERE repo_id = $1
                "#,
                id,
                sha,
            )
            .fetch_one(&mut *tx)
            .await?;
            if !commits.stored {
                return Ok(Acted::Done(None));
            }
            // Its only commit: the whole city goes.
            (commits.count > 1).then_some(sha.as_str())
        }
        Purge::Repository => None,
    };
    let bytes = sqlx::query_scalar!(
        r#"
        WITH removed AS (
            DELETE FROM results
            WHERE repo_id = $1 AND ($2::text IS NULL OR sha = $2)
            RETURNING stored_size + COALESCE(octet_length(preview), 0) AS bytes
        )
        SELECT COALESCE(sum(bytes), 0)::bigint AS "bytes!" FROM removed
        "#,
        id,
        commit,
    )
    .fetch_one(&mut *tx)
    .await?;
    let target = match commit {
        Some(sha) => format!("{full_name} · {}", sha.get(..7).unwrap_or(sha)),
        None => full_name,
    };
    let detail = format!("{} freed", byte_size(bytes));
    if commit.is_none() {
        sqlx::query!("DELETE FROM repo_views WHERE repo_id = $1", id)
            .execute(&mut *tx)
            .await?;
        sqlx::query!(
            r#"
            WITH city AS (
                SELECT featured_rank FROM repos WHERE id = $1
            ), cleared AS (
                UPDATE repos SET featured_rank = NULL, last_viewed_at = NULL
                WHERE id = $1
            )
            UPDATE repos SET featured_rank = repos.featured_rank - 1
            FROM city
            WHERE repos.id <> $1 AND repos.featured_rank > city.featured_rank
            "#,
            id,
        )
        .execute(&mut *tx)
        .await?;
    }
    audit::record(
        &mut tx,
        &Change {
            actor: Some(actor),
            action: action::CITY_PURGED,
            target: Some(&target),
            before: Some("Stored"),
            after: Some("deleted"),
            detail: Some(&detail),
            ..Change::default()
        },
    )
    .await?;
    tx.commit().await?;
    Ok(Acted::Done(Some(Purged {
        bytes,
        whole: commit.is_none(),
    })))
}

/// Writes the line of an admin's rebuild of a city, with the state of the
/// analysis it queued or, `joined`, the one under way it joined.
pub async fn record_rebuild(
    pool: &PgPool,
    actor: Person<'_>,
    repo: &RepoName,
    sha: &str,
    analysis: AnalysisId,
    joined: bool,
) -> Result<(), sqlx::Error> {
    let mut conn = pool.acquire().await?;
    let state = sqlx::query_scalar!("SELECT state FROM analyses WHERE id = $1", analysis.0)
        .fetch_optional(&mut *conn)
        .await?;
    let after = match state.as_deref() {
        Some("building") => "Building",
        Some("done") => "Done",
        Some("failed") => "Failed",
        Some("cancelled") => "Cancelled",
        _ => "Queued",
    };
    let target = format!("{repo} · {}", sha.get(..7).unwrap_or(sha));
    audit::record(
        &mut conn,
        &Change {
            actor: Some(actor),
            action: action::CITY_REBUILT,
            target: Some(&target),
            after: Some(after),
            detail: Some(if joined {
                "joined the analysis under way"
            } else {
                "at no cost"
            }),
            ..Change::default()
        },
    )
    .await
}

/// "740 KB", "2.1 MB", "14 MB", "1.4 GB", in powers of 1,024, as the admin
/// shows sizes.
pub fn byte_size(bytes: i64) -> String {
    const KIB: f64 = 1024.0;
    const MIB: f64 = KIB * 1024.0;
    const GIB: f64 = MIB * 1024.0;
    let value = bytes as f64;
    let one_decimal = |value: f64| {
        let text = format!("{value:.1}");
        text.strip_suffix(".0").map_or(text.clone(), str::to_owned)
    };
    if value < KIB {
        format!("{bytes} B")
    } else if value < MIB {
        format!("{} KB", one_decimal(value / KIB))
    } else if value < GIB {
        let megabytes = value / MIB;
        if megabytes < 10.0 {
            format!("{} MB", one_decimal(megabytes))
        } else {
            format!("{} MB", megabytes.round())
        }
    } else {
        format!("{} GB", one_decimal(value / GIB))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sizes_read_as_the_admin_shows_them() {
        assert_eq!(byte_size(512), "512 B");
        assert_eq!(byte_size(740 * 1024), "740 KB");
        assert_eq!(byte_size(2_202_010), "2.1 MB");
        assert_eq!(byte_size(3 * 1024 * 1024), "3 MB");
        assert_eq!(byte_size(14 * 1024 * 1024 + 300_000), "14 MB");
        assert_eq!(byte_size(1_503_238_554), "1.4 GB");
    }
}
