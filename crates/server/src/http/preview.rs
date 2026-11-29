//! The social preview of a city, by commit: the image a repository's page
//! names to the networks. Drawn when its analysis ended, or here, once,
//! for a result stored without one.

use axum::Router;
use axum::body::Body;
use axum::extract::rejection::PathRejection;
use axum::extract::{Path, State};
use axum::http::header::{CACHE_CONTROL, CONTENT_TYPE, ETAG};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use model::AnalysisResult;
use tokio::sync::Semaphore;

use super::repos::{commit_sha, invalid_repo, invalid_sha, matches_tag};
use super::{AppState, error, failed};
use crate::github::RepoName;
use crate::preview::{self, Summary};
use crate::store::results;

pub fn routes() -> Router<AppState> {
    Router::new().route(
        "/cities/{owner}/{repo}/at/{sha}/preview.png",
        get(preview_at),
    )
}

/// Kept a day: a commit built again by a newer analyzer may change its
/// image under the same address, which the tag then tells.
const CACHE: &str = "public, max-age=86400";

/// Previews drawn at once per instance: each reads a whole city.
static DRAWING: Semaphore = Semaphore::const_new(2);

async fn preview_at(
    State(state): State<AppState>,
    request_headers: HeaderMap,
    path: Result<Path<(String, String, String)>, PathRejection>,
) -> Response {
    let Ok(Path((owner, name, sha))) = path else {
        return invalid_repo();
    };
    let Ok(repo) = RepoName::parse(&format!("{owner}/{name}")) else {
        return invalid_repo();
    };
    let Some(sha) = commit_sha(&sha) else {
        return invalid_sha();
    };
    let stored = match results::preview_at(&state.pool, &repo, &sha).await {
        Ok(Some(stored)) => stored,
        Ok(None) => return gone(),
        Err(cause) => return failed(&cause),
    };
    let etag = format!("\"preview-{sha}-{}\"", stored.analyzer_version);
    if matches_tag(&request_headers, &etag) {
        let mut response = StatusCode::NOT_MODIFIED.into_response();
        headers(response.headers_mut(), &etag);
        return response;
    }
    let png = match stored.preview {
        Some(png) => png,
        None => match draw_late(&state, stored.id).await {
            Ok(Some(png)) => png,
            Ok(None) => return gone(),
            Err(cause) => return failed(&cause),
        },
    };
    let mut response = Response::new(Body::from(png));
    response
        .headers_mut()
        .insert(CONTENT_TYPE, HeaderValue::from_static("image/png"));
    headers(response.headers_mut(), &etag);
    response
}

fn headers(headers: &mut HeaderMap, etag: &str) {
    headers.insert(CACHE_CONTROL, HeaderValue::from_static(CACHE));
    if let Ok(etag) = HeaderValue::try_from(etag) {
        headers.insert(ETAG, etag);
    }
}

/// Draws and stores the preview of a result stored without one; `None`
/// when the result went in between.
async fn draw_late(state: &AppState, id: i64) -> anyhow::Result<Option<Vec<u8>>> {
    let _permit = DRAWING.acquire().await?;
    let Some(body) = results::body(&state.pool, id).await? else {
        return Ok(None);
    };
    let (png, summary) = tokio::task::spawn_blocking(move || {
        let json = results::decompress(&body)?;
        let result: AnalysisResult = serde_json::from_slice(&json)?;
        anyhow::Ok((preview::png(&result)?, Summary::of(&result)))
    })
    .await??;
    if !results::store_preview(&state.pool, id, &png, summary).await? {
        return Ok(None);
    }
    Ok(Some(png))
}

fn gone() -> Response {
    error(
        StatusCode::NOT_FOUND,
        "version_gone",
        "This version of the city is no longer kept.",
    )
}
