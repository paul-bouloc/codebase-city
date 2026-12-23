//! The cities anyone may browse: each repository's latest city, but the
//! hidden ones and those the web app cannot read.

use model::FORMAT_VERSION;
use sqlx::PgPool;

use super::audit::contains;
use super::views;

/// The order of the gallery.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Sort {
    /// The featured ones first, in their order, then the most viewed.
    Popular,
    /// The last built first, featured or not.
    Recent,
}

impl Sort {
    pub fn parse(code: &str) -> Option<Self> {
        Some(match code {
            "popular" => Self::Popular,
            "recent" => Self::Recent,
            _ => return None,
        })
    }
}

/// Which cities to list.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Filter {
    pub sort: Sort,
    /// Part of `owner/name`, any case.
    pub search: Option<String>,
    pub offset: i64,
    pub limit: i64,
}

/// A city of the gallery.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct City {
    /// Its result's id.
    pub result: i64,
    pub owner: String,
    pub name: String,
    pub featured: bool,
    /// RFC 3339, UTC.
    pub built_at: String,
    /// `None` for a result stored before it was counted.
    pub files: Option<i64>,
    /// As JSON: `None` when it was never worked out, empty when it cannot be.
    pub thumbnail: Option<String>,
}

/// The cities that match `filter`, and whether others follow.
pub async fn list(pool: &PgPool, filter: &Filter) -> Result<(Vec<City>, bool), sqlx::Error> {
    let search = filter
        .search
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(contains);
    let mut cities = sqlx::query_as!(
        City,
        r#"
        SELECT
            latest.id AS "result!", repos.owner AS "owner!", repos.name AS "name!",
            repos.featured_rank IS NOT NULL AS "featured!",
            to_char(latest.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
                AS "built_at!",
            latest.file_count AS "files?", latest.thumbnail AS "thumbnail?"
        FROM repos
        CROSS JOIN LATERAL (
            -- The city the repository's page opens.
            SELECT id, created_at, file_count, thumbnail
            FROM results
            WHERE repo_id = repos.id AND format_version = $1
            ORDER BY requested_at DESC,
                     string_to_array(analyzer_version, '.')::int[] DESC,
                     created_at DESC, id DESC
            LIMIT 1
        ) AS latest
        LEFT JOIN LATERAL (
            SELECT sum(views) AS views FROM repo_views
            WHERE repo_id = repos.id
              AND day > (now() AT TIME ZONE 'UTC')::date - $2::int
        ) AS seen ON true
        WHERE NOT repos.hidden
          AND ($3::text IS NULL OR repos.owner || '/' || repos.name ILIKE $3)
        ORDER BY
            CASE WHEN $4 THEN repos.featured_rank END NULLS LAST,
            CASE WHEN $4 THEN COALESCE(seen.views, 0) END DESC,
            latest.created_at DESC, repos.id DESC
        LIMIT $5 OFFSET $6
        "#,
        FORMAT_VERSION as i32,
        views::KEPT_DAYS,
        search,
        filter.sort == Sort::Popular,
        // One more, to know whether others follow.
        filter.limit + 1,
        filter.offset,
    )
    .fetch_all(pool)
    .await?;
    let limit = usize::try_from(filter.limit).unwrap_or(0);
    let more = cities.len() > limit;
    cities.truncate(limit);
    Ok((cities, more))
}
