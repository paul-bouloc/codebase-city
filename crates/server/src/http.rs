//! HTTP routes: the API under `/api`, and the web app for everything else.

pub mod admin;
pub mod admin_analyses;
pub mod admin_cities;
pub mod admin_dashboard;
pub mod admin_users;
pub mod analyses;
pub mod auth;
pub mod gallery;
pub mod history;
pub mod limits;
pub mod page;
pub mod preview;
pub mod repos;

use std::path::Path;
use std::sync::Arc;

use axum::extract::{Request, State};
use axum::handler::Handler;
use axum::http::header::{ALLOW, CACHE_CONTROL};
use axum::http::{HeaderValue, StatusCode};
use axum::middleware::{from_fn_with_state, map_response};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde::Serialize;
use sqlx::PgPool;
use tower_http::services::ServeDir;
use tower_http::trace::TraceLayer;

use crate::auth::Auth;
use crate::github::{Descriptions, GithubError};
use crate::queue::Queue;
use crate::store;
use crate::views::Views;

const VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Clone)]
pub struct AppState {
    pub pool: PgPool,
    pub auth: Arc<Auth>,
    pub queue: Queue,
    /// Repository descriptions for pages, kept a minute; a launch resolves
    /// through the queue instead, fresh.
    pub descriptions: Descriptions,
    pub limits: limits::Limits,
    /// Who opened which city today, to count each visitor once a day.
    pub views: Views,
    /// Size in bytes of the volume the database is on, when known.
    pub database_volume: Option<u64>,
}

/// Builds the whole application. Unknown paths outside `/api` get
/// `index.html`, so the front-end router can handle them, with the tags of
/// a repository's city on its page (see [`page`]). Rate limits read
/// the connection's address: serve it with
/// `into_make_service_with_connect_info::<SocketAddr>()`.
pub fn router(state: AppState, web_dir: &Path) -> Router {
    let pages = page::Pages::new(state.clone(), web_dir);
    // The last layer runs first: a request past its limits costs nothing
    // more, and a foreign request is refused before its session is read.
    let api = Router::new()
        .route("/health", get(health))
        .merge(auth::routes())
        .merge(analyses::routes())
        .merge(gallery::routes())
        .merge(history::routes())
        .merge(repos::routes())
        .merge(preview::routes())
        .merge(admin::routes())
        .merge(admin_analyses::routes())
        .merge(admin_cities::routes())
        .merge(admin_dashboard::routes())
        .merge(admin_users::routes())
        .fallback(api_not_found)
        // A known route asked with another method is unknown too: a 405 would
        // tell that an admin route exists.
        .method_not_allowed_fallback(api_not_found)
        .layer(from_fn_with_state(state.clone(), auth::sessions))
        .layer(from_fn_with_state(state.clone(), auth::check_origin))
        .layer(from_fn_with_state(state.clone(), limits::limit))
        .with_state(state);
    // Around the API as one service: each route adds `Allow` past the layers
    // a router gives its routes.
    let api = Router::new()
        .fallback_service(api)
        .layer(map_response(without_allow));

    let web = ServeDir::new(web_dir).fallback(page::page.with_state(pages));

    Router::new()
        .nest("/api", api)
        .fallback_service(web)
        // The span names the path but not the query: the sign-in callback
        // carries GitHub's code there.
        .layer(
            TraceLayer::new_for_http().make_span_with(|request: &Request<_>| {
                tracing::debug_span!(
                    "request",
                    method = %request.method(),
                    path = %request.uri().path(),
                )
            }),
        )
}

#[derive(Debug, Serialize)]
pub struct Health {
    pub status: &'static str,
    pub version: &'static str,
    pub database: &'static str,
}

async fn health(State(state): State<AppState>) -> (StatusCode, Json<Health>) {
    match store::ping(&state.pool).await {
        Ok(()) => (
            StatusCode::OK,
            Json(Health {
                status: "ok",
                version: VERSION,
                database: "ok",
            }),
        ),
        Err(error) => {
            tracing::warn!(%error, "health check: database unavailable");
            (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(Health {
                    status: "unavailable",
                    version: VERSION,
                    database: "unavailable",
                }),
            )
        }
    }
}

/// An API error, in the shape the front end expects. The `code` is stable;
/// the front end picks the message it shows.
#[derive(Debug, Serialize)]
pub struct ApiError {
    pub code: &'static str,
    pub message: &'static str,
    #[serde(skip)]
    pub status: StatusCode,
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.status, Json(self)).into_response()
    }
}

/// The answer to an unknown API route, which the admin's routes also give
/// to anyone else.
fn not_found() -> ApiError {
    ApiError {
        code: "not_found",
        message: "No such API route.",
        status: StatusCode::NOT_FOUND,
    }
}

async fn api_not_found() -> ApiError {
    not_found()
}

/// An unknown route says nothing of the methods a known one takes: the
/// router adds `Allow` to the answer of a wrong method.
async fn without_allow(mut response: Response) -> Response {
    if response.status() == StatusCode::NOT_FOUND {
        response.headers_mut().remove(ALLOW);
    }
    response
}

/// A JSON answer no cache keeps: it depends on who asks, or changes fast.
fn no_store(status: StatusCode, body: impl Serialize) -> Response {
    (
        status,
        [(CACHE_CONTROL, HeaderValue::from_static("no-store"))],
        Json(body),
    )
        .into_response()
}

fn error(status: StatusCode, code: &'static str, message: &'static str) -> Response {
    no_store(
        status,
        ApiError {
            code,
            message,
            status,
        },
    )
}

/// A private repository gets the same answer as a missing one.
fn github_refused(github: &GithubError) -> Response {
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

/// The database or a task failed: logged, and answered as unavailable.
fn failed(cause: &dyn std::fmt::Display) -> Response {
    tracing::warn!(error = %cause, "an API request failed");
    auth::unavailable().into_response()
}
