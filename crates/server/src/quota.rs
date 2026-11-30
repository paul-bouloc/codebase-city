//! What launching analyses costs: each user has a daily quota of units,
//! and the site a daily cap on the units of all users.
//!
//! Costs live on the analyses themselves (`analyses.cost`): 1 reserved at
//! launch, the repository's cost once done, 0 when it fails or is
//! cancelled. An admin's retry is not charged to its launcher
//! (`analyses.charged`), but its cost counts in the site's cap. A day's use
//! is the sum of the costs of the charged analyses launched that day, from
//! midnight UTC, or from the admin's reset of that day for a user
//! (`usage_start`). A user keeps their last reset only: an analysis that
//! ends after a reset of a later day counts its own day from midnight, which
//! can only lower what it costs.

use serde::Serialize;
use sqlx::{PgConnection, PgExecutor, PgPool};

use crate::github::RepoName;
use crate::queue::{Admission, AnalysisId};

const MB: u64 = 1024 * 1024;
const GB: u64 = 1024 * MB;

/// Units a repository costs: `1 + ⌊MB of code kept / 50⌋ + ⌊GB unpacked⌋`,
/// so 1 for most repositories and about 5 for the largest.
pub fn cost(kept_bytes: u64, unpacked_bytes: u64) -> i32 {
    let units = 1 + kept_bytes / (50 * MB) + unpacked_bytes / GB;
    i32::try_from(units).unwrap_or(i32::MAX)
}

/// What building a repository will cost, from the last run that measured it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Estimate {
    pub units: i32,
    /// The commit to build may differ from the one measured: the figure is
    /// told as "about", unless the repository is far from every threshold.
    pub about: bool,
}

impl Estimate {
    /// The cost of a repository of this size, and how sure it is.
    pub fn of(kept_bytes: u64, unpacked_bytes: u64) -> Self {
        // Half of each threshold: a commit or two cannot cross it.
        let far = kept_bytes < 25 * MB && unpacked_bytes < GB / 2;
        Self {
            units: cost(kept_bytes, unpacked_bytes),
            about: !far,
        }
    }
}

/// The cost of building `repo`, from the sizes of the last run that read
/// it, whoever launched it and however it ended; none if no run measured it.
pub async fn estimate(pool: &PgPool, repo: &RepoName) -> Result<Option<Estimate>, sqlx::Error> {
    let sizes = sqlx::query!(
        r#"
        SELECT
            (analyses.report -> 'sizes' ->> 'kept')::numeric::bigint AS "kept!",
            (analyses.report -> 'sizes' ->> 'unpacked')::numeric::bigint AS "unpacked!"
        FROM analyses JOIN repos ON repos.id = analyses.repo_id
        WHERE lower(repos.owner) = lower($1) AND lower(repos.name) = lower($2)
          AND jsonb_typeof(analyses.report -> 'sizes' -> 'kept') = 'number'
          AND jsonb_typeof(analyses.report -> 'sizes' -> 'unpacked') = 'number'
        ORDER BY COALESCE(analyses.started_at, analyses.queued_at) DESC, analyses.id DESC
        LIMIT 1
        "#,
        repo.owner(),
        repo.name(),
    )
    .fetch_optional(pool)
    .await?;
    Ok(sizes.map(|sizes| {
        let bytes = |n: i64| u64::try_from(n).unwrap_or(0);
        Estimate::of(bytes(sizes.kept), bytes(sizes.unpacked))
    }))
}

/// A user's quota for today.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Quota {
    /// Never below 0.
    pub left: i32,
    pub limit: i32,
    /// The next midnight UTC, RFC 3339.
    pub resets_at: String,
}

/// What a user may do, as the database says now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Account {
    pub blocked: bool,
    pub quota: Quota,
}

/// A user's account, or nothing for a user removed meanwhile.
pub async fn account(
    executor: impl PgExecutor<'_>,
    user_id: i64,
) -> Result<Option<Account>, sqlx::Error> {
    let row = sqlx::query!(
        r#"
        SELECT
            users.blocked_at IS NOT NULL AS "blocked!",
            quota_limit(users.id) AS "limit!",
            (
                SELECT COALESCE(sum(cost), 0) FROM analyses
                WHERE requested_by = users.id AND charged
                  AND queued_at >= usage_start(users.id, now())
            )::int AS "used!",
            to_char(
                (date_trunc('day', now(), 'UTC') + interval '1 day') AT TIME ZONE 'UTC',
                'YYYY-MM-DD"T"HH24:MI:SS"Z"'
            ) AS "resets_at!"
        FROM users WHERE users.id = $1
        "#,
        user_id,
    )
    .fetch_optional(executor)
    .await?;
    Ok(row.map(|row| Account {
        blocked: row.blocked,
        quota: Quota {
            left: (row.limit - row.used).max(0),
            limit: row.limit,
            resets_at: row.resets_at,
        },
    }))
}

/// Whether building is paused for maintenance: `None` when it is not,
/// otherwise the time it should end, when set (RFC 3339). The setting
/// `maintenance` pauses it as `{"until": "<RFC 3339>" | null}`; absent, or
/// anything but an object, it does not.
pub async fn maintenance(pool: &PgPool) -> Result<Option<Option<String>>, sqlx::Error> {
    sqlx::query_scalar!(
        r#"
        SELECT CASE WHEN jsonb_typeof(value -> 'until') = 'string' THEN value ->> 'until' END
        FROM settings WHERE key = 'maintenance' AND jsonb_typeof(value) = 'object'
        "#,
    )
    .fetch_optional(pool)
    .await
}

/// Whether the site has launched today's cap of units: nobody can launch
/// until midnight UTC.
pub async fn site_limit_reached(pool: &PgPool) -> Result<bool, sqlx::Error> {
    let mut conn = pool.acquire().await?;
    let (used, limit) = site(&mut conn).await?;
    Ok(used >= limit)
}

/// Units launched today on the whole site, and the daily cap: the setting
/// within the bounds `settings` reads it with.
async fn site(conn: &mut PgConnection) -> Result<(i32, i32), sqlx::Error> {
    let row = sqlx::query!(
        r#"
        SELECT
            (
                SELECT COALESCE(sum(cost), 0) FROM analyses
                WHERE queued_at >= date_trunc('day', now(), 'UTC')
            )::int AS "used!",
            COALESCE((
                SELECT GREATEST(1, LEAST(floor(value::numeric), 1000000000))::int
                FROM settings
                WHERE key = 'quota_site_day' AND jsonb_typeof(value) = 'number'
            ), 200) AS "limit!"
        "#,
    )
    .fetch_one(conn)
    .await?;
    Ok((row.used, row.limit))
}

/// Why a user may not launch a new analysis.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    /// Blocked since the request was checked.
    Blocked,
    /// Removed since the request was checked, sessions included.
    SignedOut,
    /// One analysis at a time per account: this one is queued or building.
    AlreadyBuilding {
        id: AnalysisId,
        repo: String,
        /// Its stage code, none while it waits in the queue.
        stage: Option<String>,
    },
    SiteLimitReached,
    QuotaExhausted {
        resets_at: String,
    },
}

/// Admits a signed-in user's analysis: one at a time, within the site's
/// cap and their quota, reserving 1 unit.
pub struct Launcher {
    pub user_id: i64,
}

impl Admission for Launcher {
    type Refusal = Refusal;

    fn requester(&self) -> Option<i64> {
        Some(self.user_id)
    }

    /// Locks the user's row: two clicks at once launch one analysis.
    async fn hold(&self, conn: &mut PgConnection) -> Result<(), sqlx::Error> {
        sqlx::query_scalar!(
            "SELECT id FROM users WHERE id = $1 FOR UPDATE",
            self.user_id
        )
        .fetch_optional(conn)
        .await
        .map(|_| ())
    }

    async fn admit(&self, conn: &mut PgConnection) -> Result<Result<i32, Refusal>, sqlx::Error> {
        // Read again under the lock: the request was checked before it.
        let Some(account) = account(&mut *conn, self.user_id).await? else {
            return Ok(Err(Refusal::SignedOut));
        };
        if account.blocked {
            return Ok(Err(Refusal::Blocked));
        }
        let building = sqlx::query!(
            r#"
            SELECT analyses.id, repos.owner, repos.name, analyses.stage
            FROM analyses JOIN repos ON repos.id = analyses.repo_id
            WHERE analyses.requested_by = $1 AND analyses.state IN ('queued', 'building')
              -- An admin's retry runs beside the launcher's own analyses.
              AND analyses.charged
            ORDER BY analyses.queued_at
            LIMIT 1
            "#,
            self.user_id,
        )
        .fetch_optional(&mut *conn)
        .await?;
        if let Some(building) = building {
            return Ok(Err(Refusal::AlreadyBuilding {
                id: AnalysisId(building.id),
                repo: format!("{}/{}", building.owner, building.name),
                stage: building.stage,
            }));
        }
        let (site_used, site_limit) = site(conn).await?;
        if site_used >= site_limit {
            return Ok(Err(Refusal::SiteLimitReached));
        }
        if account.quota.left < 1 {
            return Ok(Err(Refusal::QuotaExhausted {
                resets_at: account.quota.resets_at,
            }));
        }
        Ok(Ok(1))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn most_repositories_cost_one_unit() {
        assert_eq!(cost(0, 0), 1);
        assert_eq!(cost(50 * MB - 1, GB - 1), 1);
    }

    #[test]
    fn large_repositories_cost_more() {
        assert_eq!(cost(50 * MB, 0), 2);
        assert_eq!(cost(0, GB), 2);
        assert_eq!(cost(120 * MB, 2 * GB + 300 * MB), 5);
        assert_eq!(cost(u64::MAX, u64::MAX), i32::MAX);
    }

    #[test]
    fn an_estimate_is_told_plainly_only_far_from_every_threshold() {
        assert_eq!(
            Estimate::of(MB, 10 * MB),
            Estimate {
                units: 1,
                about: false
            }
        );
        // One unit, but near a threshold: a few commits could cross it.
        assert_eq!(
            Estimate::of(40 * MB, 10 * MB),
            Estimate {
                units: 1,
                about: true
            }
        );
        assert_eq!(
            Estimate::of(MB, GB - 1),
            Estimate {
                units: 1,
                about: true
            }
        );
        assert_eq!(
            Estimate::of(120 * MB, 2 * GB + 300 * MB),
            Estimate {
                units: 5,
                about: true
            }
        );
    }
}
