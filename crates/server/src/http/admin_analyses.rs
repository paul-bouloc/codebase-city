//! The admin's analyses, under `/api/admin/analyses`: the list, the detail
//! of one, and what the admin does to one, cancel or retry.

use axum::Router;
use axum::extract::rejection::{PathRejection, QueryRejection};
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::Response;
use axum::routing::{get, post};
use serde::{Deserialize, Serialize};

use super::admin::{Admin, MAX_FILTER_CHARS};
use super::{AppState, error, failed, no_store};
use crate::ingest::Limits;
use crate::queue::report::Report;
use crate::queue::{AnalysisId, Failure};
use crate::store::admin_analyses::{self, Acted, Filter, Period, Retried, Row, STATES};
use crate::store::audit::Person;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/admin/analyses", get(list))
        .route("/admin/analyses/{id}", get(detail))
        .route("/admin/analyses/{id}/cancel", post(cancel))
        .route("/admin/analyses/{id}/retry", post(retry))
}

#[derive(Deserialize)]
struct ListParams {
    /// States, comma-separated; every state when absent.
    status: Option<String>,
    period: Option<String>,
    user: Option<String>,
    repo: Option<String>,
    page: Option<i64>,
}

/// The filter the parameters ask for, if they make sense. By default, every
/// analysis of the last 30 days.
fn filter(params: ListParams) -> Option<Filter> {
    let too_long = |text: &Option<String>| {
        text.as_ref()
            .is_some_and(|text| text.chars().count() > MAX_FILTER_CHARS)
    };
    if too_long(&params.user) || too_long(&params.repo) {
        return None;
    }
    let states = match params.status.as_deref() {
        None => STATES.iter().map(|&state| state.to_owned()).collect(),
        Some("") => Vec::new(),
        Some(states) => {
            let states: Vec<String> = states.split(',').map(str::to_owned).collect();
            if !states.iter().all(|state| STATES.contains(&state.as_str())) {
                return None;
            }
            states
        }
    };
    let period = match params.period.as_deref() {
        None => Period::Month,
        Some(code) => Period::parse(code)?,
    };
    let page = params.page.unwrap_or(1);
    (page >= 1).then_some(Filter {
        states,
        period,
        user: params.user,
        repo: params.repo,
        page,
    })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct AnalysisJson {
    id: i64,
    repo: String,
    sha: String,
    launcher: Option<String>,
    state: String,
    stage: Option<String>,
    failure: Option<&'static str>,
    /// The limit in force its failure went over, in bytes or files.
    limit: Option<u64>,
    cost: i32,
    charged: bool,
    cancelled_by: Option<String>,
    retried_as: Option<i64>,
    queued_at: String,
    started_at: Option<String>,
    duration_ms: Option<i64>,
    files: Option<i32>,
}

impl From<Row> for AnalysisJson {
    fn from(row: Row) -> Self {
        let failure = row.error.as_deref().map(Failure::from_code);
        // The limit as it was when the analysis failed; before it was kept,
        // limits were the defaults.
        let limit = failure.and_then(|failure| {
            failure.limit(&Limits::default()).map(|old| {
                row.failure_limit
                    .and_then(|limit| u64::try_from(limit).ok())
                    .unwrap_or(old)
            })
        });
        Self {
            id: row.id,
            repo: format!("{}/{}", row.owner, row.name),
            sha: row.sha,
            launcher: row.launcher,
            state: row.state,
            stage: row.stage,
            failure: failure.map(Failure::code),
            limit,
            cost: row.cost,
            charged: row.charged,
            cancelled_by: row.cancelled_by,
            retried_as: row.retried_as,
            queued_at: row.queued_at,
            started_at: row.started_at,
            duration_ms: row.duration_ms,
            files: row.files,
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ListJson {
    total: i64,
    page: i64,
    page_size: i64,
    analyses: Vec<AnalysisJson>,
}

/// A page of analyses, newest first.
async fn list(
    State(state): State<AppState>,
    _admin: Admin,
    params: Result<Query<ListParams>, QueryRejection>,
) -> Response {
    let Some(filter) = params.ok().and_then(|Query(params)| filter(params)) else {
        return error(
            StatusCode::BAD_REQUEST,
            "invalid_filter",
            "Expected known states and period, and a page from 1.",
        );
    };
    match admin_analyses::list(&state.pool, &filter).await {
        Ok(page) => no_store(
            StatusCode::OK,
            ListJson {
                total: page.total,
                page: page.page,
                page_size: admin_analyses::PAGE_SIZE,
                analyses: page.rows.into_iter().map(AnalysisJson::from).collect(),
            },
        ),
        Err(error) => failed(&error),
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DetailJson {
    analysis: AnalysisJson,
    finished_at: Option<String>,
    /// Time in line, up to this answer while it waits.
    queued_ms: Option<i64>,
    /// None for an analysis run before reports were kept.
    report: Option<Report>,
    city_stored: bool,
}

/// One analysis, with how its last run went.
async fn detail(
    State(state): State<AppState>,
    _admin: Admin,
    id: Result<Path<i64>, PathRejection>,
) -> Response {
    let Ok(Path(id)) = id else {
        return no_such_analysis();
    };
    match admin_analyses::detail(&state.pool, AnalysisId(id)).await {
        Ok(None) => no_such_analysis(),
        Ok(Some(detail)) => {
            let report = detail.report.and_then(|json| {
                serde_json::from_str(&json)
                    .inspect_err(|error| {
                        tracing::warn!(analysis = id, %error, "could not read the report");
                    })
                    .ok()
            });
            no_store(
                StatusCode::OK,
                DetailJson {
                    analysis: detail.row.into(),
                    finished_at: detail.finished_at,
                    queued_ms: detail.queued_ms,
                    report,
                    city_stored: detail.city_stored,
                },
            )
        }
        Err(error) => failed(&error),
    }
}

fn no_such_analysis() -> Response {
    error(
        StatusCode::NOT_FOUND,
        "no_such_analysis",
        "No such analysis.",
    )
}

/// What an action did: `cancelled`, `queued`, `joined` or `stored`, with the
/// analysis it is about now; none when the commit has its city.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ActedJson {
    outcome: &'static str,
    analysis: Option<AnalysisJson>,
}

/// Its state no longer allows the action: the analysis as it is.
fn refused(code: &str, message: &str, row: Row) -> Response {
    no_store(
        StatusCode::CONFLICT,
        serde_json::json!({
            "code": code,
            "message": message,
            "analysis": AnalysisJson::from(row),
        }),
    )
}

/// Cancels an analysis queued or building, and gives its launcher back what
/// it reserved.
async fn cancel(
    State(state): State<AppState>,
    Admin(session): Admin,
    id: Result<Path<i64>, PathRejection>,
) -> Response {
    let Ok(Path(id)) = id else {
        return no_such_analysis();
    };
    let actor = Person {
        id: session.user.id,
        login: &session.user.login,
    };
    match admin_analyses::cancel(&state.pool, actor, AnalysisId(id)).await {
        Ok(Acted::Unknown) => no_such_analysis(),
        Ok(Acted::Refused(row)) => refused(
            "not_cancellable",
            "This analysis has ended: there is nothing to cancel.",
            *row,
        ),
        Ok(Acted::Done(row)) => {
            tracing::info!(analysis = id, "analysis cancelled by an admin");
            state.queue.changed();
            no_store(
                StatusCode::OK,
                ActedJson {
                    outcome: "cancelled",
                    analysis: Some(row.into()),
                },
            )
        }
        Err(error) => failed(&error),
    }
}

/// Retries a failed analysis for its launcher, at no cost to them.
async fn retry(
    State(state): State<AppState>,
    Admin(session): Admin,
    id: Result<Path<i64>, PathRejection>,
) -> Response {
    let Ok(Path(id)) = id else {
        return no_such_analysis();
    };
    let actor = Person {
        id: session.user.id,
        login: &session.user.login,
    };
    let (outcome, analysis) = match admin_analyses::retry(&state.pool, actor, AnalysisId(id)).await
    {
        Ok(Acted::Unknown) => return no_such_analysis(),
        Ok(Acted::Refused(row)) => {
            return refused(
                "not_retryable",
                "Only a failed analysis, not retried yet, can be retried.",
                *row,
            );
        }
        Ok(Acted::Done(Retried::Queued(row))) => ("queued", Some(row)),
        Ok(Acted::Done(Retried::Joined(row))) => ("joined", Some(row)),
        Ok(Acted::Done(Retried::Stored)) => ("stored", None),
        Ok(Acted::Done(Retried::LauncherBlocked)) => {
            return error(
                StatusCode::CONFLICT,
                "launcher_blocked",
                "Its launcher is blocked: unblock them to retry it.",
            );
        }
        Err(error) => return failed(&error),
    };
    if let Some(row) = &analysis {
        tracing::info!(
            analysis = id,
            retry = row.id,
            outcome,
            "analysis retried by an admin"
        );
        state.queue.queued();
    }
    no_store(
        StatusCode::OK,
        ActedJson {
            outcome,
            analysis: analysis.map(AnalysisJson::from),
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn params(status: Option<&str>, period: Option<&str>, page: i64) -> ListParams {
        ListParams {
            status: status.map(str::to_owned),
            period: period.map(str::to_owned),
            user: None,
            repo: None,
            page: Some(page),
        }
    }

    #[test]
    fn the_list_takes_known_values_only() {
        let all = filter(params(None, None, 1)).unwrap();
        assert_eq!(all.states.len(), 5);
        assert_eq!(all.period, Period::Month);
        let failed = filter(params(Some("failed,cancelled"), Some("7d"), 2)).unwrap();
        assert_eq!(failed.states, ["failed", "cancelled"]);
        assert_eq!(failed.period, Period::Week);
        assert!(filter(params(Some(""), None, 1)).unwrap().states.is_empty());
        assert!(filter(params(Some("running"), None, 1)).is_none());
        assert!(filter(params(None, Some("year"), 1)).is_none());
        assert!(filter(params(None, None, 0)).is_none());
    }
}
