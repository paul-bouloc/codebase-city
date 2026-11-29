//! The audit log: every change made from the admin, and a few made by the
//! system, kept [`KEPT_DAYS`]. A change and its line are written in the same
//! transaction, so neither exists without the other.

use sqlx::{PgConnection, PgPool};

/// Days a line is kept, as 24-hour days.
pub const KEPT_DAYS: i32 = 365;
/// Lines a page holds.
pub const PAGE_SIZE: i64 = 25;
/// What a deleted account's logins become.
pub const DELETED_USER: &str = "deleted user";

/// Codes of the actions, as the admin names them.
pub mod action {
    /// A stored commit removed past the limit of commits kept per repository.
    pub const OLD_COMMIT_REMOVED: &str = "old_commit_removed";
}

/// Someone known by their id and login.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Person<'a> {
    pub id: i64,
    pub login: &'a str,
}

/// A line to write. Without an actor, the system did it.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Change<'a> {
    pub actor: Option<Person<'a>>,
    pub action: &'a str,
    pub target: Option<&'a str>,
    pub user: Option<Person<'a>>,
    pub before: Option<&'a str>,
    pub after: Option<&'a str>,
    pub detail: Option<&'a str>,
    pub note: Option<&'a str>,
}

/// Writes a line, in the transaction of the change it records.
pub async fn record(conn: &mut PgConnection, change: &Change<'_>) -> Result<(), sqlx::Error> {
    sqlx::query!(
        r#"
        INSERT INTO audit_log
            (actor_id, actor_login, action, target, user_id, user_login,
             before, after, detail, note)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        "#,
        change.actor.map(|actor| actor.id),
        change.actor.map(|actor| actor.login),
        change.action,
        change.target,
        change.user.map(|user| user.id),
        change.user.map(|user| user.login),
        change.before,
        change.after,
        change.detail,
        change.note,
    )
    .execute(conn)
    .await
    .map(|_| ())
}

/// Before an account goes: its logins become [`DELETED_USER`] in every line,
/// and what the admin wrote about it is erased.
pub async fn forget_user(conn: &mut PgConnection, user_id: i64) -> Result<(), sqlx::Error> {
    sqlx::query!(
        r#"
        UPDATE audit_log SET
            actor_login = CASE WHEN actor_id = $1 THEN $2 ELSE actor_login END,
            user_login = CASE WHEN user_id = $1 THEN $2 ELSE user_login END,
            note = CASE WHEN user_id = $1 THEN NULL ELSE note END
        WHERE actor_id = $1 OR user_id = $1
        "#,
        user_id,
        DELETED_USER,
    )
    .execute(conn)
    .await
    .map(|_| ())
}

/// Removes the lines older than [`KEPT_DAYS`]. How many were removed.
pub async fn forget_old(pool: &PgPool) -> Result<u64, sqlx::Error> {
    sqlx::query!(
        "DELETE FROM audit_log WHERE at < now() - $1::int * interval '24 hours'",
        KEPT_DAYS,
    )
    .execute(pool)
    .await
    .map(|done| done.rows_affected())
}

/// Who did it, in a filter.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum By {
    Anyone,
    System,
    Login(String),
}

/// Which lines to list.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Filter {
    /// Part of the target, or of the login of the user concerned, any case.
    pub search: Option<String>,
    pub action: Option<String>,
    pub by: By,
    /// Lines of the last `days` 24-hour days.
    pub days: i32,
    /// From 1.
    pub page: i64,
}

/// One line, as the admin shows it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Line {
    pub id: i64,
    /// RFC 3339, UTC.
    pub at: String,
    /// `None` for the system.
    pub actor_login: Option<String>,
    pub action: String,
    pub target: Option<String>,
    pub user_login: Option<String>,
    pub before: Option<String>,
    pub after: Option<String>,
    pub detail: Option<String>,
    pub note: Option<String>,
}

/// A page of lines, newest first.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Page {
    /// Lines that match the filter, on every page.
    pub total: i64,
    /// The page given, from 1: the one asked for, or the last one when
    /// the log got shorter since.
    pub page: i64,
    pub lines: Vec<Line>,
    /// Logins that did something within the year, for the filter.
    pub actors: Vec<String>,
}

/// `text` as a `LIKE` pattern that matches it anywhere, its wildcards
/// taken literally.
pub(super) fn contains(text: &str) -> String {
    let mut pattern = String::from("%");
    for c in text.chars() {
        if matches!(c, '%' | '_' | '\\') {
            pattern.push('\\');
        }
        pattern.push(c);
    }
    pattern.push('%');
    pattern
}

/// The page of lines that match `filter`.
pub async fn page(pool: &PgPool, filter: &Filter) -> Result<Page, sqlx::Error> {
    let search = filter
        .search
        .as_deref()
        .map(str::trim)
        .filter(|search| !search.is_empty())
        .map(contains);
    let (system, login) = match &filter.by {
        By::Anyone => (false, None),
        By::System => (true, None),
        By::Login(login) => (false, Some(login.as_str())),
    };
    // One snapshot: the total agrees with the lines.
    let mut tx = pool.begin().await?;
    sqlx::query!("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        .execute(&mut *tx)
        .await?;
    let total = sqlx::query_scalar!(
        r#"
        SELECT count(*) AS "total!" FROM audit_log
        WHERE at >= now() - $1::int * interval '24 hours'
          AND ($2::text IS NULL OR target ILIKE $2 OR user_login ILIKE $2)
          AND ($3::text IS NULL OR action = $3)
          AND (NOT $4 OR actor_login IS NULL)
          AND ($5::text IS NULL OR lower(actor_login) = lower($5))
        "#,
        filter.days,
        search,
        filter.action,
        system,
        login,
    )
    .fetch_one(&mut *tx)
    .await?;
    // Old lines expire every day: a page past the end becomes the last one.
    let last = ((total + PAGE_SIZE - 1) / PAGE_SIZE).max(1);
    let page = filter.page.clamp(1, last);
    let offset = (page - 1) * PAGE_SIZE;
    let lines = sqlx::query_as!(
        Line,
        r#"
        SELECT id, actor_login, action, target, user_login, before, after, detail, note,
               to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "at!"
        FROM audit_log
        WHERE at >= now() - $1::int * interval '24 hours'
          AND ($2::text IS NULL OR target ILIKE $2 OR user_login ILIKE $2)
          AND ($3::text IS NULL OR action = $3)
          AND (NOT $4 OR actor_login IS NULL)
          AND ($5::text IS NULL OR lower(actor_login) = lower($5))
        ORDER BY at DESC, id DESC
        LIMIT $6 OFFSET $7
        "#,
        filter.days,
        search,
        filter.action,
        system,
        login,
        PAGE_SIZE,
        offset,
    )
    .fetch_all(&mut *tx)
    .await?;
    let actors = sqlx::query_scalar!(
        r#"
        SELECT DISTINCT actor_login AS "login!" FROM audit_log
        WHERE actor_login IS NOT NULL AND actor_login <> $1
        ORDER BY 1
        "#,
        DELETED_USER,
    )
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Page {
        total,
        page,
        lines,
        actors,
    })
}

#[cfg(test)]
mod tests {
    use super::contains;

    #[test]
    fn a_search_takes_wildcards_literally() {
        assert_eq!(contains("linux"), "%linux%");
        assert_eq!(contains("50%_a\\b"), "%50\\%\\_a\\\\b%");
    }
}
