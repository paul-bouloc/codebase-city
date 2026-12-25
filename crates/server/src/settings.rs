//! The settings the admin edits, stored in the `settings` table and applied
//! without a restart: limits, guards, timeouts and maintenance.
//!
//! Each one has a default and bounds. A value missing from the table, or
//! that is not what it should be, reads as its default; one out of its
//! bounds reads as the nearest bound. Saving checks the bounds and the rules
//! between settings, with the admin's own words.

use std::collections::BTreeMap;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use sqlx::{PgConnection, PgPool};

use crate::ingest::Limits;
use crate::store::audit::{self, Change, Person};

/// Workers each instance starts: the setting decides how many of them work.
pub const MAX_PARALLEL: usize = 8;

const MB: u64 = 1024 * 1024;

/// A ceiling for the settings without a maximum, as the form has.
const LARGEST: i64 = 1_000_000_000;

/// Everything the admin sets, as the admin's API reads and writes it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Settings {
    /// Analyses a day per user.
    pub user_quota: i64,
    /// Analyses a day for the whole site.
    pub site_limit: i64,
    /// Analyses each instance runs at once.
    pub workers: i64,
    pub archive_mb: i64,
    /// A fraction is fine: 2.5.
    pub unpacked_gb: f64,
    pub max_files: i64,
    pub kept_mb: i64,
    pub download_seconds: i64,
    pub analysis_seconds: i64,
    pub commits_kept: i64,
    pub maintenance: Maintenance,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Maintenance {
    /// Building is paused; viewing stays on.
    pub on: bool,
    /// When building should be back, RFC 3339, while on. Null otherwise.
    pub until: Option<String>,
}

/// A whole-number setting: its key in the table and in the API, how the
/// audit log names it, its unit there, its default and its bounds.
/// The queries that read a setting in SQL (quotas, commits kept) clamp it
/// within the same bounds.
struct Whole {
    key: &'static str,
    field: &'static str,
    name: &'static str,
    unit: Option<&'static str>,
    default: i64,
    min: i64,
    max: Option<i64>,
    get: fn(&Settings) -> i64,
    set: fn(&mut Settings, i64),
}

const WHOLES: [Whole; 9] = [
    Whole {
        key: "quota_per_user_day",
        field: "userQuota",
        name: "Per-user quota",
        unit: None,
        default: 10,
        min: 1,
        max: Some(200),
        get: |s| s.user_quota,
        set: |s, v| s.user_quota = v,
    },
    Whole {
        key: "quota_site_day",
        field: "siteLimit",
        name: "Daily site limit",
        unit: None,
        default: 200,
        min: 1,
        max: None,
        get: |s| s.site_limit,
        set: |s, v| s.site_limit = v,
    },
    Whole {
        key: "analyses_parallel",
        field: "workers",
        name: "Parallel analyses",
        unit: None,
        default: 2,
        min: 1,
        max: Some(8),
        get: |s| s.workers,
        set: |s, v| s.workers = v,
    },
    Whole {
        key: "archive_mb",
        field: "archiveMb",
        name: "Max archive size",
        unit: Some("MB"),
        default: 512,
        min: 1,
        max: Some(2048),
        get: |s| s.archive_mb,
        set: |s, v| s.archive_mb = v,
    },
    Whole {
        key: "max_files",
        field: "maxFiles",
        name: "Max source files",
        unit: None,
        default: 50_000,
        min: 100,
        max: Some(200_000),
        get: |s| s.max_files,
        set: |s, v| s.max_files = v,
    },
    Whole {
        key: "kept_mb",
        field: "keptMb",
        name: "Max kept source",
        unit: Some("MB"),
        default: 400,
        min: 1,
        max: None,
        get: |s| s.kept_mb,
        set: |s, v| s.kept_mb = v,
    },
    Whole {
        key: "download_seconds",
        field: "downloadSeconds",
        name: "Download timeout",
        unit: Some("s"),
        default: 60,
        min: 10,
        max: Some(600),
        get: |s| s.download_seconds,
        set: |s, v| s.download_seconds = v,
    },
    Whole {
        key: "analysis_seconds",
        field: "analysisSeconds",
        name: "Analysis timeout",
        unit: Some("s"),
        default: 180,
        min: 30,
        max: Some(1800),
        get: |s| s.analysis_seconds,
        set: |s, v| s.analysis_seconds = v,
    },
    Whole {
        key: "results_kept_per_repo",
        field: "commitsKept",
        name: "Commits kept per repository",
        unit: None,
        default: 3,
        min: 1,
        max: Some(10),
        get: |s| s.commits_kept,
        set: |s, v| s.commits_kept = v,
    },
];

const UNPACKED_KEY: &str = "unpacked_gb";
const UNPACKED_FIELD: &str = "unpackedGb";
const UNPACKED_DEFAULT: f64 = 2.5;
const MAINTENANCE_KEY: &str = "maintenance";
const MAINTENANCE_FIELD: &str = "maintenanceUntil";

impl Default for Settings {
    fn default() -> Self {
        let mut settings = Self {
            user_quota: 0,
            site_limit: 0,
            workers: 0,
            archive_mb: 0,
            unpacked_gb: UNPACKED_DEFAULT,
            max_files: 0,
            kept_mb: 0,
            download_seconds: 0,
            analysis_seconds: 0,
            commits_kept: 0,
            maintenance: Maintenance {
                on: false,
                until: None,
            },
        };
        for whole in &WHOLES {
            (whole.set)(&mut settings, whole.default);
        }
        settings
    }
}

impl Settings {
    /// The guards of an ingestion. The limits that are no setting keep
    /// their defaults.
    pub fn limits(&self) -> Limits {
        let mb = |value: i64| u64::try_from(value).unwrap_or(0).saturating_mul(MB);
        Limits {
            archive_bytes: mb(self.archive_mb),
            unpacked_bytes: gb_bytes(self.unpacked_gb),
            kept_bytes: mb(self.kept_mb),
            kept_files: u32::try_from(self.max_files).unwrap_or(u32::MAX),
            download: seconds(self.download_seconds),
            ..Limits::default()
        }
    }

    pub fn analysis_timeout(&self) -> Duration {
        seconds(self.analysis_seconds)
    }

    /// Analyses one instance runs at once.
    pub fn parallel(&self) -> usize {
        usize::try_from(self.workers)
            .unwrap_or(1)
            .clamp(1, MAX_PARALLEL)
    }
}

fn seconds(value: i64) -> Duration {
    Duration::from_secs(u64::try_from(value).unwrap_or(0))
}

/// Gigabytes, a fraction included, in bytes.
fn gb_bytes(gb: f64) -> u64 {
    // Bounded by LARGEST gigabytes, well within an f64 and a u64 of bytes.
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let bytes = (gb * 1024.0 * MB as f64).round() as u64;
    bytes
}

/// What the table holds, as `key → JSON`.
async fn stored(
    conn: &mut PgConnection,
) -> Result<BTreeMap<String, serde_json::Value>, sqlx::Error> {
    let rows = sqlx::query!(r#"SELECT key, value::text AS "value!" FROM settings"#)
        .fetch_all(conn)
        .await?;
    Ok(rows
        .into_iter()
        .filter_map(|row| Some((row.key, serde_json::from_str(&row.value).ok()?)))
        .collect())
}

/// The settings in force.
pub async fn read(pool: &PgPool) -> Result<Settings, sqlx::Error> {
    let mut conn = pool.acquire().await?;
    read_in(&mut conn).await
}

/// The settings in force, as a transaction sees them.
pub async fn read_in(conn: &mut PgConnection) -> Result<Settings, sqlx::Error> {
    Ok(from_stored(&stored(conn).await?))
}

fn from_stored(stored: &BTreeMap<String, serde_json::Value>) -> Settings {
    let mut settings = Settings::default();
    for whole in &WHOLES {
        let value = stored
            .get(whole.key)
            .and_then(serde_json::Value::as_f64)
            .filter(|value| value.is_finite())
            .map_or(whole.default, |value| {
                // Rounded down, then held within the bounds.
                #[allow(clippy::cast_possible_truncation)]
                let floor = value.floor().clamp(-1e15, 1e15) as i64;
                floor.clamp(whole.min, whole.max.unwrap_or(LARGEST))
            });
        (whole.set)(&mut settings, value);
    }
    settings.unpacked_gb = stored
        .get(UNPACKED_KEY)
        .and_then(serde_json::Value::as_f64)
        .filter(|value| value.is_finite() && *value > 0.0)
        .map_or(UNPACKED_DEFAULT, |value| value.min(LARGEST as f64));
    // `{"until": "<RFC 3339>" | null}` pauses building; anything else does not.
    settings.maintenance = match stored.get(MAINTENANCE_KEY) {
        Some(serde_json::Value::Object(object)) => Maintenance {
            on: true,
            until: object
                .get("until")
                .and_then(serde_json::Value::as_str)
                .map(str::to_owned),
        },
        _ => Maintenance {
            on: false,
            until: None,
        },
    };
    settings
}

/// Why each setting cannot be saved, by its field in the API, in the
/// admin's words: the form's own messages.
pub type Errors = BTreeMap<&'static str, String>;

/// "50,000", "2.5".
fn number(value: f64) -> String {
    let rounded = (value * 100.0).round() / 100.0;
    let whole = rounded.trunc();
    #[allow(clippy::cast_possible_truncation)]
    let digits = (whole.abs() as i64).to_string();
    let mut grouped = String::new();
    for (index, digit) in digits.chars().enumerate() {
        if index > 0 && (digits.len() - index).is_multiple_of(3) {
            grouped.push(',');
        }
        grouped.push(digit);
    }
    let fraction = format!("{:.2}", rounded - whole);
    let fraction = fraction
        .trim_start_matches('-')
        .trim_start_matches('0')
        .trim_end_matches('0')
        .trim_end_matches('.');
    let sign = if rounded < 0.0 { "-" } else { "" };
    format!("{sign}{grouped}{fraction}")
}

/// The bounds of each setting, then the rules between them once both sides
/// are within theirs. The return time is checked as it is saved.
pub fn check(settings: &Settings) -> Errors {
    let mut errors = Errors::new();
    for whole in &WHOLES {
        let value = (whole.get)(settings);
        let min = number(whole.min as f64);
        let message = match whole.max {
            Some(max) if value < whole.min || value > max => Some(format!(
                "Enter a number from {min} to {}.",
                number(max as f64)
            )),
            None if value < whole.min => Some(format!("Enter at least {min}.")),
            None if value > LARGEST => Some("Enter a smaller number.".to_owned()),
            _ => None,
        };
        if let Some(message) = message {
            errors.insert(whole.field, message);
        }
    }
    let unpacked = settings.unpacked_gb;
    if !unpacked.is_finite() || unpacked <= 0.0 {
        errors.insert(UNPACKED_FIELD, "Enter more than 0.".to_owned());
    } else if unpacked > LARGEST as f64 {
        errors.insert(UNPACKED_FIELD, "Enter a smaller number.".to_owned());
    }
    let fine = |field: &str| !errors.contains_key(field);
    let mut crossed = Errors::new();
    if fine("userQuota") && fine("siteLimit") && settings.site_limit < settings.user_quota {
        crossed.insert(
            "siteLimit",
            "The daily site limit must be at least the per-user quota.".to_owned(),
        );
    }
    let unpacked_mb = unpacked * 1024.0;
    if fine("archiveMb") && fine(UNPACKED_FIELD) && unpacked_mb <= settings.archive_mb as f64 {
        crossed.insert(
            UNPACKED_FIELD,
            "The unpacked size must be more than the archive size.".to_owned(),
        );
    }
    if fine(UNPACKED_FIELD) && fine("keptMb") && settings.kept_mb as f64 > unpacked_mb {
        crossed.insert(
            "keptMb",
            "The kept source must be at most the unpacked size.".to_owned(),
        );
    }
    if !settings.maintenance.on && settings.maintenance.until.is_some() {
        crossed.insert(
            MAINTENANCE_FIELD,
            "A return time needs maintenance mode on.".to_owned(),
        );
    }
    errors.extend(crossed);
    errors
}

/// Why saving did not happen.
#[derive(Debug, thiserror::Error)]
pub enum SaveError {
    #[error("settings out of their rules")]
    Invalid(Errors),
    #[error(transparent)]
    Database(#[from] sqlx::Error),
}

/// One setting that changed, as the audit log and the admin read it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Changed {
    pub name: &'static str,
    pub before: String,
    pub after: String,
}

/// Action of the audit log for a setting changed.
pub const SETTING_CHANGED: &str = "setting_changed";

fn whole_text(whole: &Whole, value: i64) -> String {
    let value = number(value as f64);
    match whole.unit {
        Some(unit) => format!("{value} {unit}"),
        None => value,
    }
}

fn maintenance_text(maintenance: &Maintenance) -> String {
    match (&maintenance.on, &maintenance.until) {
        (false, _) => "off".to_owned(),
        (true, None) => "on".to_owned(),
        (true, Some(until)) => format!("on until {}", until_text(until)),
    }
}

/// "2026-11-29T15:00:00Z" as "15:00 UTC": the line's own date says the day.
fn until_text(until: &str) -> String {
    until
        .get(11..16)
        .map_or_else(|| until.to_owned(), |time| format!("{time} UTC"))
}

/// Saves every setting at once, with one line of the audit log for each
/// that changed, by `actor`. Checked first: nothing is saved while one
/// setting breaks a rule. A new return time must come within a day, give or
/// take a browser's clock a few minutes ahead, and is stored in UTC.
pub async fn save(
    pool: &PgPool,
    actor: Person<'_>,
    wanted: &Settings,
) -> Result<(Settings, Vec<Changed>), SaveError> {
    let errors = check(wanted);
    if !errors.is_empty() {
        return Err(SaveError::Invalid(errors));
    }
    let mut tx = pool.begin().await?;
    // One save at a time: the lines of the log follow one another.
    sqlx::query!("LOCK TABLE settings IN SHARE ROW EXCLUSIVE MODE")
        .execute(&mut *tx)
        .await?;
    let before = from_stored(&stored(&mut tx).await?);
    let mut wanted = wanted.clone();
    // A return time kept as it was is not checked again: it may have passed
    // while other settings change.
    let kept = wanted.maintenance.on && before.maintenance.until == wanted.maintenance.until;
    if let Some(until) = wanted.maintenance.until.as_ref().filter(|_| !kept) {
        let normalized = sqlx::query_scalar!(
            r#"
            SELECT CASE WHEN at > now() AND at <= now() + interval '24 hours 5 minutes'
                THEN to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') END
            FROM (SELECT CASE WHEN $1 ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$'
                THEN $1::timestamptz END AS at) AS given
            "#,
            until,
        )
        .fetch_one(&mut *tx)
        .await?;
        match normalized {
            Some(normalized) => wanted.maintenance.until = Some(normalized),
            None => {
                let mut errors = Errors::new();
                errors.insert(
                    MAINTENANCE_FIELD,
                    "Enter a time within the next 24 hours.".to_owned(),
                );
                return Err(SaveError::Invalid(errors));
            }
        }
    }
    let mut changes = Vec::new();
    for whole in &WHOLES {
        let (old, new) = ((whole.get)(&before), (whole.get)(&wanted));
        if old != new {
            put(&mut tx, whole.key, &serde_json::json!(new)).await?;
            changes.push(Changed {
                name: whole.name,
                before: whole_text(whole, old),
                after: whole_text(whole, new),
            });
        }
    }
    #[allow(clippy::float_cmp)]
    if before.unpacked_gb != wanted.unpacked_gb {
        put(
            &mut tx,
            UNPACKED_KEY,
            &serde_json::json!(wanted.unpacked_gb),
        )
        .await?;
        changes.push(Changed {
            name: "Max unpacked size",
            before: format!("{} GB", number(before.unpacked_gb)),
            after: format!("{} GB", number(wanted.unpacked_gb)),
        });
    }
    if before.maintenance != wanted.maintenance {
        let value = if wanted.maintenance.on {
            serde_json::json!({ "until": wanted.maintenance.until })
        } else {
            serde_json::Value::Null
        };
        put(&mut tx, MAINTENANCE_KEY, &value).await?;
        changes.push(Changed {
            name: "Maintenance mode",
            before: maintenance_text(&before.maintenance),
            after: maintenance_text(&wanted.maintenance),
        });
    }
    for change in &changes {
        audit::record(
            &mut tx,
            &Change {
                actor: Some(actor),
                action: SETTING_CHANGED,
                target: Some(change.name),
                before: Some(&change.before),
                after: Some(&change.after),
                ..Change::default()
            },
        )
        .await?;
    }
    tx.commit().await?;
    Ok((wanted, changes))
}

async fn put(
    conn: &mut PgConnection,
    key: &str,
    value: &serde_json::Value,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        r#"
        INSERT INTO settings (key, value) VALUES ($1, $2::text::jsonb)
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
        "#,
        key,
        value.to_string(),
    )
    .execute(conn)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn with(change: impl FnOnce(&mut Settings)) -> Settings {
        let mut settings = Settings::default();
        change(&mut settings);
        settings
    }

    #[test]
    fn the_defaults_are_the_guards_of_old() {
        let settings = Settings::default();
        assert!(check(&settings).is_empty());
        let limits = settings.limits();
        let old = Limits::default();
        assert_eq!(limits.archive_bytes, old.archive_bytes);
        assert_eq!(limits.unpacked_bytes, old.unpacked_bytes);
        assert_eq!(limits.kept_bytes, old.kept_bytes);
        assert_eq!(limits.kept_files, old.kept_files);
        assert_eq!(limits.download, old.download);
        assert_eq!(settings.analysis_timeout(), Duration::from_secs(180));
        assert_eq!(settings.parallel(), 2);
    }

    #[test]
    fn numbers_read_as_the_form_writes_them() {
        assert_eq!(number(50_000.0), "50,000");
        assert_eq!(number(200.0), "200");
        assert_eq!(number(2.5), "2.5");
        assert_eq!(number(1_234_567.25), "1,234,567.25");
        assert_eq!(number(0.0), "0");
    }

    #[test]
    fn bounds_and_rules_between_settings_are_checked() {
        let errors = check(&with(|s| {
            s.user_quota = 0;
            s.max_files = 300_000;
            s.download_seconds = 5;
        }));
        assert_eq!(errors["userQuota"], "Enter a number from 1 to 200.");
        assert_eq!(errors["maxFiles"], "Enter a number from 100 to 200,000.");
        assert_eq!(errors["downloadSeconds"], "Enter a number from 10 to 600.");
        assert_eq!(errors.len(), 3);

        let errors = check(&with(|s| {
            s.user_quota = 20;
            s.site_limit = 8;
            s.archive_mb = 2048;
            s.unpacked_gb = 2.0;
        }));
        assert_eq!(
            errors["siteLimit"],
            "The daily site limit must be at least the per-user quota."
        );
        assert_eq!(
            errors["unpackedGb"],
            "The unpacked size must be more than the archive size."
        );
        assert_eq!(errors.len(), 2);

        let errors = check(&with(|s| s.kept_mb = 3000));
        assert_eq!(
            errors["keptMb"],
            "The kept source must be at most the unpacked size."
        );
        assert_eq!(
            check(&with(|s| s.unpacked_gb = 0.0))["unpackedGb"],
            "Enter more than 0."
        );
        assert_eq!(
            check(&with(|s| s.site_limit = 0))["siteLimit"],
            "Enter at least 1."
        );
    }

    #[test]
    fn stored_values_out_of_their_bounds_read_as_the_nearest() {
        let stored: BTreeMap<String, serde_json::Value> = [
            ("analyses_parallel", serde_json::json!(16)),
            ("quota_per_user_day", serde_json::json!("ten")),
            ("archive_mb", serde_json::json!(100.7)),
            ("unpacked_gb", serde_json::json!(-1)),
            ("maintenance", serde_json::json!({ "until": null })),
        ]
        .into_iter()
        .map(|(key, value)| (key.to_owned(), value))
        .collect();
        let settings = from_stored(&stored);
        assert_eq!(settings.workers, 8);
        assert_eq!(settings.user_quota, 10);
        assert_eq!(settings.archive_mb, 100);
        assert!((settings.unpacked_gb - 2.5).abs() < f64::EPSILON);
        assert_eq!(
            settings.maintenance,
            Maintenance {
                on: true,
                until: None
            }
        );
    }
}
