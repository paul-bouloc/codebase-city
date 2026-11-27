//! Launching an analysis, following it, and cancelling it while it waits.

mod events;

use axum::extract::rejection::{JsonRejection, PathRejection};
use axum::extract::{Path, State};
use axum::http::header::CACHE_CONTROL;
use axum::http::{HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use super::auth::{SignedIn, unavailable};
use super::{ApiError, AppState};
use crate::github::{GithubError, RepoName};
use crate::queue::{AnalysisId, Reading, State as AnalysisState, SubmitError, Submitted};
use crate::quota::{self, Launcher, Refusal};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/analyses", post(launch))
        .route("/analyses/{id}", get(follow))
        .route("/analyses/{id}/events", get(events::follow_live))
        .route("/analyses/{id}/cancel", post(cancel))
}

#[derive(Deserialize)]
struct LaunchBody {
    repo: String,
}

/// Launches an analysis of the last commit of a repository's default
/// branch, or says why not. The checks run in a fixed order, so a user who
/// fails several gets the first one's answer.
async fn launch(
    State(state): State<AppState>,
    signed_in: Option<SignedIn>,
    body: Result<Json<LaunchBody>, JsonRejection>,
) -> Response {
    match quota::maintenance(&state.pool).await {
        Ok(None) => {}
        Ok(Some(until)) => {
            return refused(
                StatusCode::SERVICE_UNAVAILABLE,
                "maintenance",
                "Building is paused for maintenance.",
                json!({ "until": until }),
            );
        }
        Err(error) => return failed(&error),
    }
    let Some(SignedIn(session)) = signed_in else {
        return signed_out();
    };
    let user_id = session.user.id;
    match quota::account(&state.pool, user_id).await {
        Ok(Some(account)) if account.blocked => return blocked(),
        Ok(Some(_)) => {}
        Ok(None) => return signed_out(),
        Err(error) => return failed(&error),
    }
    let Some(repo) = body
        .ok()
        .and_then(|Json(body)| RepoName::parse(&body.repo).ok())
    else {
        return error(
            StatusCode::BAD_REQUEST,
            "invalid_repo",
            "Expected a GitHub repository as owner/name.",
        );
    };

    let (snapshot, submitted) = match state.queue.submit_as(&repo, &Launcher { user_id }).await {
        Ok(submitted) => submitted,
        Err(SubmitError::Github(error)) => return github_refused(&error),
        Err(SubmitError::Store(error)) => return failed(&error),
        Err(SubmitError::Database(error)) => return failed(&error),
    };
    match submitted {
        Submitted::Ready => personal(
            StatusCode::OK,
            json!({ "state": "ready", "repo": snapshot.repo.to_string(), "sha": snapshot.sha }),
        ),
        Submitted::Joined(id) => match state.queue.get(id).await {
            Ok(Some(analysis)) => refused(
                StatusCode::CONFLICT,
                "being_built",
                "This city is already being built.",
                // When someone launched it.
                json!({ "analysisId": id.0, "startedAt": analysis.queued_at }),
            ),
            // Removed with its repository in between: rare enough to retry.
            Ok(None) => unavailable().into_response(),
            Err(error) => failed(&error),
        },
        Submitted::Refused(Refusal::Blocked) => blocked(),
        Submitted::Refused(Refusal::SignedOut) => signed_out(),
        Submitted::Refused(Refusal::AlreadyBuilding { id, repo, stage }) => refused(
            StatusCode::CONFLICT,
            "already_building",
            "You already have a city being built.",
            json!({ "analysisId": id.0, "repo": repo, "stage": stage }),
        ),
        Submitted::Refused(Refusal::SiteLimitReached) => error(
            StatusCode::TOO_MANY_REQUESTS,
            "site_limit_reached",
            "Codebase City has reached today's limit.",
        ),
        Submitted::Refused(Refusal::QuotaExhausted { resets_at }) => refused(
            StatusCode::TOO_MANY_REQUESTS,
            "quota_exhausted",
            "You've used today's analyses.",
            json!({ "resetsAt": resets_at }),
        ),
        Submitted::Queued(id) => match state.queue.position(id).await {
            // Taken by an idle worker already: it was first in line.
            Ok(position) => personal(
                StatusCode::ACCEPTED,
                json!({ "analysisId": id.0, "state": "queued", "position": position.unwrap_or(1) }),
            ),
            Err(error) => failed(&error),
        },
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Followed {
    repo: String,
    sha: String,
    state: &'static str,
    stage: Option<&'static str>,
    failure: Option<&'static str>,
    /// In the queue, from 1.
    position: Option<u64>,
    queued_at: String,
    started_at: Option<String>,
    finished_at: Option<String>,
    /// For its launcher only.
    #[serde(skip_serializing_if = "Option::is_none")]
    cost: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    refunded: Option<bool>,
}

/// Where an analysis stands. Anyone may follow it; its launcher also sees
/// what it costs them.
async fn follow(
    State(state): State<AppState>,
    signed_in: Option<SignedIn>,
    id: Result<Path<i64>, PathRejection>,
) -> Response {
    let Ok(Path(id)) = id else {
        return no_such_analysis();
    };
    match followed(&state, AnalysisId(id), viewer(signed_in)).await {
        Ok(Some(followed)) => personal(StatusCode::OK, followed),
        Ok(None) => no_such_analysis(),
        Err(error) => failed(&error),
    }
}

/// The user who asks, if signed in.
fn viewer(signed_in: Option<SignedIn>) -> Option<i64> {
    signed_in.map(|SignedIn(session)| session.user.id)
}

/// Where an analysis stands, as `viewer` may see it; none if it does not
/// exist.
async fn followed(
    state: &AppState,
    id: AnalysisId,
    viewer: Option<i64>,
) -> Result<Option<Followed>, sqlx::Error> {
    let reading = state.queue.read(id).await?;
    Ok(reading.map(|reading| picture(&reading, viewer)))
}

/// An analysis as `viewer` may see it: its cost is its launcher's business.
fn picture(reading: &Reading, viewer: Option<i64>) -> Followed {
    let analysis = &reading.analysis;
    let launcher = viewer.is_some_and(|viewer| analysis.requested_by == Some(viewer));
    let refunded = matches!(
        analysis.state,
        AnalysisState::Failed | AnalysisState::Cancelled
    );
    Followed {
        repo: analysis.repo.clone(),
        sha: analysis.sha.clone(),
        state: analysis.state.code(),
        stage: analysis.stage.map(|stage| stage.code()),
        failure: analysis.failure.map(|failure| failure.code()),
        position: reading.position,
        queued_at: analysis.queued_at.clone(),
        started_at: analysis.started_at.clone(),
        finished_at: analysis.finished_at.clone(),
        cost: launcher.then_some(analysis.cost),
        refunded: launcher.then_some(refunded),
    }
}

/// Cancels an analysis still waiting in the queue, for its launcher, who
/// gets their unit back.
async fn cancel(
    State(state): State<AppState>,
    SignedIn(session): SignedIn,
    id: Result<Path<i64>, PathRejection>,
) -> Response {
    let Ok(Path(id)) = id else {
        return no_such_analysis();
    };
    let id = AnalysisId(id);
    let user_id = session.user.id;
    // Someone else's analysis is not told apart from a missing one.
    match state.queue.get(id).await {
        Ok(Some(analysis)) if analysis.requested_by == Some(user_id) => {}
        Ok(_) => return no_such_analysis(),
        Err(error) => return failed(&error),
    }
    match state.queue.cancel_launched(id, user_id).await {
        Ok(true) => {}
        Ok(false) => {
            return error(
                StatusCode::CONFLICT,
                "not_cancellable",
                "This build can no longer be cancelled.",
            );
        }
        Err(error) => return failed(&error),
    }
    match quota::account(&state.pool, user_id).await {
        Ok(Some(account)) => personal(
            StatusCode::OK,
            json!({ "state": "cancelled", "quota": account.quota }),
        ),
        Ok(None) => signed_out(),
        Err(error) => failed(&error),
    }
}

/// A JSON answer no cache keeps: it depends on who asks, or changes fast.
pub(super) fn personal(status: StatusCode, body: impl Serialize) -> Response {
    (
        status,
        [(CACHE_CONTROL, HeaderValue::from_static("no-store"))],
        Json(body),
    )
        .into_response()
}

pub(super) fn error(status: StatusCode, code: &'static str, message: &'static str) -> Response {
    personal(
        status,
        ApiError {
            code,
            message,
            status,
        },
    )
}

/// An error with details beside its `code` and `message`.
fn refused(status: StatusCode, code: &str, message: &str, details: Value) -> Response {
    let mut body = Map::new();
    body.insert("code".into(), code.into());
    body.insert("message".into(), message.into());
    if let Value::Object(details) = details {
        body.extend(details);
    }
    personal(status, Value::Object(body))
}

fn blocked() -> Response {
    error(
        StatusCode::FORBIDDEN,
        "blocked",
        "This account can't build cities.",
    )
}

fn signed_out() -> Response {
    error(
        StatusCode::UNAUTHORIZED,
        "signed_out",
        "Sign in to do this.",
    )
}

fn no_such_analysis() -> Response {
    error(StatusCode::NOT_FOUND, "not_found", "No such analysis.")
}

/// A private repository gets the same answer as a missing one.
pub(super) fn github_refused(github: &GithubError) -> Response {
    match github {
        GithubError::NotFound => error(
            StatusCode::NOT_FOUND,
            "not_found",
            "No public repository with this name.",
        ),
        GithubError::Empty => error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "empty",
            "This repository is empty.",
        ),
        GithubError::RateLimited | GithubError::Unavailable | GithubError::Unexpected(_) => {
            tracing::warn!(error = %github, "GitHub could not resolve a repository");
            error(
                StatusCode::SERVICE_UNAVAILABLE,
                "github_unavailable",
                "GitHub didn't answer. Try again in a moment.",
            )
        }
    }
}

pub(super) fn failed(cause: &dyn std::fmt::Display) -> Response {
    tracing::warn!(error = %cause, "an API request failed");
    unavailable().into_response()
}
