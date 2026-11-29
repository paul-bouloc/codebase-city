//! Users and their sessions. A session is found by the SHA-256 of the token
//! its cookie holds; the token itself is never stored.

use std::time::Duration;

use sqlx::PgPool;

use super::audit;

/// How long a session lasts after its last refresh.
pub const SESSION_LIFETIME: Duration = Duration::from_secs(30 * 24 * 60 * 60);
/// How often a session in use is pushed back, at most: once a day, so
/// reading a session does not write to the database on every request.
pub const REFRESH_EVERY: Duration = Duration::from_secs(24 * 60 * 60);

/// Who GitHub says signed in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Identity {
    pub github_id: i64,
    pub login: String,
    pub avatar_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct User {
    pub id: i64,
    pub github_id: i64,
    pub login: String,
    pub avatar_url: Option<String>,
    /// RFC 3339, UTC.
    pub created_at: String,
}

/// A live session, with its user.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Session {
    pub id: i64,
    pub user: User,
    /// Last pushed back more than [`REFRESH_EVERY`] ago.
    pub stale: bool,
}

/// The SHA-256 of a session token.
pub type TokenHash = [u8; 32];

fn seconds(duration: Duration) -> i64 {
    i64::try_from(duration.as_secs()).unwrap_or(i64::MAX)
}

/// Records a sign-in: creates or updates the user, and opens a session.
/// Sessions past their end, anyone's, are removed on the way.
pub async fn sign_in(
    pool: &PgPool,
    identity: &Identity,
    token_hash: &TokenHash,
) -> Result<i64, sqlx::Error> {
    let mut tx = pool.begin().await?;
    let user_id = sqlx::query_scalar!(
        r#"
        INSERT INTO users (github_id, login, avatar_url) VALUES ($1, $2, $3)
        ON CONFLICT (github_id) DO UPDATE SET
            login = EXCLUDED.login,
            avatar_url = EXCLUDED.avatar_url,
            last_seen_at = now()
        RETURNING id
        "#,
        identity.github_id,
        identity.login,
        identity.avatar_url,
    )
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query!("DELETE FROM sessions WHERE expires_at <= now()")
        .execute(&mut *tx)
        .await?;
    sqlx::query!(
        r#"
        INSERT INTO sessions (token_hash, user_id, expires_at)
        VALUES ($1, $2, now() + $3::bigint * interval '1 second')
        "#,
        token_hash.as_slice(),
        user_id,
        seconds(SESSION_LIFETIME),
    )
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(user_id)
}

/// The live session with this token, if any.
pub async fn find_session(
    pool: &PgPool,
    token_hash: &TokenHash,
) -> Result<Option<Session>, sqlx::Error> {
    let row = sqlx::query!(
        r#"
        SELECT s.id, s.refreshed_at < now() - $2::bigint * interval '1 second' AS "stale!",
               u.id AS user_id, u.github_id, u.login, u.avatar_url,
               to_char(u.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
                   AS "created_at!"
        FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = $1 AND s.expires_at > now()
        "#,
        token_hash.as_slice(),
        seconds(REFRESH_EVERY),
    )
    .fetch_optional(pool)
    .await?;
    Ok(row.map(|row| Session {
        id: row.id,
        stale: row.stale,
        user: User {
            id: row.user_id,
            github_id: row.github_id,
            login: row.login,
            avatar_url: row.avatar_url,
            created_at: row.created_at,
        },
    }))
}

/// Pushes a session back to [`SESSION_LIFETIME`] from now, and notes the
/// user's visit, unless it was pushed back less than [`REFRESH_EVERY`] ago.
/// One statement: of several requests of one page, only the first pushes
/// it back. Returns whether this call did.
pub async fn refresh_session(pool: &PgPool, session: &Session) -> Result<bool, sqlx::Error> {
    let pushed = sqlx::query_scalar!(
        r#"
        WITH pushed AS (
            UPDATE sessions
            SET expires_at = now() + $2::bigint * interval '1 second', refreshed_at = now()
            WHERE id = $1 AND refreshed_at < now() - $3::bigint * interval '1 second'
            RETURNING user_id
        )
        UPDATE users SET last_seen_at = now()
        FROM pushed WHERE users.id = pushed.user_id
        RETURNING users.id
        "#,
        session.id,
        seconds(SESSION_LIFETIME),
        seconds(REFRESH_EVERY),
    )
    .fetch_optional(pool)
    .await?;
    Ok(pushed.is_some())
}

/// Ends the session with this token. Ending an unknown one is not an error.
pub async fn sign_out(pool: &PgPool, token_hash: &TokenHash) -> Result<(), sqlx::Error> {
    sqlx::query!(
        "DELETE FROM sessions WHERE token_hash = $1",
        token_hash.as_slice()
    )
    .execute(pool)
    .await
    .map(|_| ())
}

/// Deletes a user. Their sessions go with them, the analyses they launched
/// stay, launched by no one, and the audit log forgets their login. Deleting
/// an unknown one is not an error.
pub async fn delete(pool: &PgPool, user_id: i64) -> Result<(), sqlx::Error> {
    let mut tx = pool.begin().await?;
    // A line about them written meanwhile (a block) holds a key share on
    // their row: the lock waits for it, so it is forgotten too, and holds
    // off the next ones until the user is gone.
    sqlx::query!(
        "SELECT 1 AS one FROM users WHERE id = $1 FOR UPDATE",
        user_id
    )
    .fetch_optional(&mut *tx)
    .await?;
    audit::forget_user(&mut tx, user_id).await?;
    sqlx::query!("DELETE FROM users WHERE id = $1", user_id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await
}
