//! The gallery of the home page: the cities already built, a few at a
//! time, each with what its card draws. Public.

use std::io::Write;

use axum::Router;
use axum::extract::rejection::QueryRejection;
use axum::extract::{Query, State};
use axum::http::header::{CACHE_CONTROL, CONTENT_ENCODING, CONTENT_TYPE, VARY};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::Response;
use axum::routing::get;
use model::{AnalysisResult, Thumbnail};
use serde::{Deserialize, Serialize};
use tokio::sync::Semaphore;

use super::admin::MAX_FILTER_CHARS;
use super::repos::accepts_brotli;
use super::{AppState, error, failed};
use crate::store::gallery::{self, City, Filter, Sort};
use crate::store::results;

/// Cards of the first page: two rows.
const FIRST_PAGE: i64 = 8;
/// Cards of each page after it.
const NEXT_PAGE: i64 = 12;
/// Far past what anyone scrolls to.
const MAX_OFFSET: i64 = 100_000;

/// Fast enough for each answer, and the maps still shrink sixfold.
const QUALITY: u32 = 5;
const WINDOW: u32 = 22;

/// Thumbnails worked out at once per instance: each reads a whole city.
static WORKING_OUT: Semaphore = Semaphore::const_new(2);
/// Answers compressed at once per instance.
static COMPRESSING: Semaphore = Semaphore::const_new(4);

pub fn routes() -> Router<AppState> {
    Router::new().route("/gallery", get(list))
}

#[derive(Deserialize)]
struct ListParams {
    sort: Option<String>,
    q: Option<String>,
    offset: Option<i64>,
}

/// The page the parameters ask for, if they make sense: by default, the
/// first of the popular ones.
fn filter(params: ListParams) -> Option<Filter> {
    let sort = match params.sort.as_deref() {
        None => Sort::Popular,
        Some(code) => Sort::parse(code)?,
    };
    if params
        .q
        .as_ref()
        // Postgres takes no NUL in a text.
        .is_some_and(|text| text.chars().count() > MAX_FILTER_CHARS || text.contains('\0'))
    {
        return None;
    }
    let offset = params.offset.unwrap_or(0);
    (0..=MAX_OFFSET).contains(&offset).then_some(Filter {
        sort,
        search: params.q,
        offset,
        limit: if offset == 0 { FIRST_PAGE } else { NEXT_PAGE },
    })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ListJson {
    cities: Vec<CityJson>,
    /// The offset of the next page, if there is one.
    next: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CityJson {
    repo: String,
    featured: bool,
    built_at: String,
    files: i64,
    /// Missing when it could not be worked out: the card does without.
    thumbnail: Option<Thumbnail>,
}

async fn list(
    State(state): State<AppState>,
    request_headers: HeaderMap,
    params: Result<Query<ListParams>, QueryRejection>,
) -> Response {
    let Some(filter) = params.ok().and_then(|Query(params)| filter(params)) else {
        return error(
            StatusCode::BAD_REQUEST,
            "invalid_filter",
            "Expected popular or recent, a short text and an offset from 0.",
        );
    };
    let (rows, more) = match gallery::list(&state.pool, &filter).await {
        Ok(listed) => listed,
        Err(cause) => return failed(&cause),
    };
    let mut cities = Vec::with_capacity(rows.len());
    for row in rows {
        match city_json(&state, row).await {
            Ok(city) => cities.push(city),
            Err(cause) => return failed(&cause),
        }
    }
    let body = ListJson {
        cities,
        next: more.then_some(filter.offset + filter.limit),
    };
    match respond(body, accepts_brotli(&request_headers)).await {
        Ok(response) => response,
        Err(cause) => failed(&cause),
    }
}

async fn city_json(state: &AppState, city: City) -> anyhow::Result<CityJson> {
    let (thumbnail, files) = match city.thumbnail {
        Some(json) => (read(city.result, &json), city.files),
        None => work_out(state, city.result).await?,
    };
    Ok(CityJson {
        repo: format!("{}/{}", city.owner, city.name),
        featured: city.featured,
        built_at: city.built_at,
        files: city.files.or(files).unwrap_or(0),
        thumbnail,
    })
}

/// A stored thumbnail; none for the empty one of a result without.
fn read(result: i64, json: &str) -> Option<Thumbnail> {
    if json.is_empty() {
        return None;
    }
    serde_json::from_str(json)
        .inspect_err(|error| tracing::warn!(result, %error, "could not read a thumbnail"))
        .ok()
}

/// Works out and stores the thumbnail of a result stored without one, with
/// its count of files. A result that cannot be read is marked so, and
/// never tried again until it is saved again.
async fn work_out(
    state: &AppState,
    result: i64,
) -> anyhow::Result<(Option<Thumbnail>, Option<i64>)> {
    let _permit = WORKING_OUT.acquire().await?;
    let Some(body) = results::body(&state.pool, result).await? else {
        // Removed in between.
        return Ok((None, None));
    };
    let worked_out = tokio::task::spawn_blocking(move || {
        let city: AnalysisResult = serde_json::from_slice(&results::decompress(&body)?)?;
        let files = i64::try_from(city.files.name.len())?;
        anyhow::Ok((results::thumbnail_json(&city)?, files))
    })
    .await
    .map_err(anyhow::Error::from)
    .flatten();
    let (json, files) = match worked_out {
        Ok((json, files)) => (json, Some(files)),
        Err(error) => {
            tracing::warn!(result, %error, "could not work out a thumbnail");
            (String::new(), None)
        }
    };
    results::store_thumbnail(&state.pool, result, &json, files).await?;
    Ok((read(result, &json), files))
}

/// The page, in brotli to a client that accepts it. No cache keeps it: a
/// city hidden or built a moment ago shows so at once.
async fn respond(body: ListJson, brotli: bool) -> anyhow::Result<Response> {
    let _permit = COMPRESSING.acquire().await?;
    let bytes = tokio::task::spawn_blocking(move || {
        let json = serde_json::to_vec(&body)?;
        if !brotli {
            return anyhow::Ok(json);
        }
        let mut writer = brotli::CompressorWriter::new(Vec::new(), 64 * 1024, QUALITY, WINDOW);
        writer.write_all(&json)?;
        Ok(writer.into_inner())
    })
    .await??;
    let mut response = Response::new(bytes.into());
    let headers = response.headers_mut();
    headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(VARY, HeaderValue::from_static("Accept-Encoding"));
    if brotli {
        headers.insert(CONTENT_ENCODING, HeaderValue::from_static("br"));
    }
    Ok(response)
}
