//! The admin's first page, `/api/admin/dashboard`: the state of the site in
//! one answer.

use axum::Router;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::Response;
use axum::routing::get;
use serde::Serialize;

use super::admin::Admin;
use super::admin_analyses::AnalysisJson;
use super::{AppState, failed, no_store};
use crate::queue::FailureFamily;
use crate::store::admin_dashboard::{self, Dashboard, Day, Failures, Stuck, StuckBy};

pub fn routes() -> Router<AppState> {
    Router::new().route("/admin/dashboard", get(dashboard))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct FailuresJson {
    too_large: i64,
    timeout: i64,
    github: i64,
    internal: i64,
}

impl From<Failures> for FailuresJson {
    fn from(failures: Failures) -> Self {
        Self {
            too_large: failures.of(FailureFamily::TooLarge),
            timeout: failures.of(FailureFamily::Timeout),
            github: failures.of(FailureFamily::Github),
            internal: failures.of(FailureFamily::Internal),
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DayJson {
    day: String,
    units: i64,
    launched: i64,
    ended: i64,
    cpu_ms: i64,
    failures: FailuresJson,
}

impl From<Day> for DayJson {
    fn from(day: Day) -> Self {
        Self {
            day: day.day,
            units: day.units,
            launched: day.launched,
            ended: day.ended,
            cpu_ms: day.cpu_ms,
            failures: day.failures.into(),
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct StuckJson {
    /// `waiting` or `silent`.
    by: &'static str,
    id: i64,
    repo: String,
    since: String,
    for_ms: i64,
}

impl From<Stuck> for StuckJson {
    fn from(stuck: Stuck) -> Self {
        Self {
            by: match stuck.by {
                StuckBy::Waiting => "waiting",
                StuckBy::Silent => "silent",
            },
            id: stuck.id,
            repo: stuck.repo,
            since: stuck.since,
            for_ms: stuck.for_ms,
        }
    }
}

#[derive(Debug, Serialize)]
struct FailingJson {
    failures: FailuresJson,
    /// Analyses looked at, failed or not.
    of: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct AlertsJson {
    stuck: Option<StuckJson>,
    failing: Option<FailingJson>,
    limit_reached_at: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct LineJson {
    building: i64,
    queued: i64,
    oldest_ms: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct StorageJson {
    database_bytes: i64,
    /// None when the server was not told.
    volume_bytes: Option<u64>,
    cities: i64,
    average_bytes: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DashboardJson {
    at: String,
    resets_at: String,
    site_limit: i64,
    alerts: AlertsJson,
    line: LineJson,
    active: i64,
    signed_up: i64,
    /// Today last.
    days: Vec<DayJson>,
    storage: StorageJson,
    latest: Vec<AnalysisJson>,
}

impl DashboardJson {
    fn new(read: Dashboard, volume_bytes: Option<u64>) -> Self {
        Self {
            at: read.at,
            resets_at: read.resets_at,
            site_limit: read.site_limit,
            alerts: AlertsJson {
                stuck: read.alerts.stuck.map(StuckJson::from),
                failing: read.alerts.failing.map(|(failures, of)| FailingJson {
                    failures: failures.into(),
                    of,
                }),
                limit_reached_at: read.alerts.limit_reached_at,
            },
            line: LineJson {
                building: read.line.building,
                queued: read.line.queued,
                oldest_ms: read.line.oldest_ms,
            },
            active: read.active,
            signed_up: read.signed_up,
            days: read.days.into_iter().map(DayJson::from).collect(),
            storage: StorageJson {
                database_bytes: read.storage.database_bytes,
                volume_bytes,
                cities: read.storage.cities,
                average_bytes: read.storage.average_bytes,
            },
            latest: read.latest.into_iter().map(AnalysisJson::from).collect(),
        }
    }
}

/// The state of the site, now.
async fn dashboard(State(state): State<AppState>, _admin: Admin) -> Response {
    match admin_dashboard::read(&state.pool).await {
        Ok(read) => no_store(
            StatusCode::OK,
            DashboardJson::new(read, state.database_volume),
        ),
        Err(error) => failed(&error),
    }
}
