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
use sqlx::PgPool;
use tokio::sync::Semaphore;

use super::admin::MAX_FILTER_CHARS;
use super::repos::accepts_brotli;
use super::{AppState, error, failed};
use crate::store::gallery::{self, City, Filter, Sort};
use crate::store::results::{self, StoredThumbnail};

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
    /// Missing for an old result that cannot be read.
    files: Option<i64>,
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
        cities.extend(complete(&state.pool, row).await);
    }
    let next = more.then_some(filter.offset + filter.limit);
    match respond(cities, next, accepts_brotli(&request_headers)).await {
        Ok(response) => response,
        Err(cause) => failed(&cause),
    }
}

/// The city with its thumbnail, worked out if it never was; `None` when it
/// was removed in between. One that fails shows without: the others of its
/// page do not wait for it to be mended.
async fn complete(pool: &PgPool, mut city: City) -> Option<City> {
    if city.thumbnail.is_some() {
        return Some(city);
    }
    let result = city.result;
    let pool = pool.clone();
    // On a task of its own: a browser that leaves does not stop it halfway,
    // for the next one to start it again.
    let worked_out = tokio::spawn(async move { work_out(&pool, result).await })
        .await
        .map_err(anyhow::Error::from)
        .flatten();
    match worked_out {
        Ok(Some(stored)) => {
            city.thumbnail = stored.thumbnail;
            city.files = city.files.or(stored.files);
            Some(city)
        }
        Ok(None) => None,
        Err(error) => {
            tracing::warn!(result, %error, "could not complete a city of the gallery");
            Some(city)
        }
    }
}

/// Works out and stores the thumbnail of a result stored without one, with
/// its count of files; `None` when the result is gone. A result that cannot
/// be read is marked so, and never tried again until it is saved again.
async fn work_out(pool: &PgPool, result: i64) -> anyhow::Result<Option<StoredThumbnail>> {
    let _permit = WORKING_OUT.acquire().await?;
    // Another request may have done it while this one waited.
    match results::thumbnail_of(pool, result).await? {
        Some(stored) if stored.thumbnail.is_none() => {}
        done => return Ok(done),
    }
    let Some(body) = results::body(pool, result).await? else {
        return Ok(None);
    };
    let read = tokio::task::spawn_blocking(move || {
        let city: AnalysisResult = serde_json::from_slice(&results::decompress(&body)?)?;
        let files = i64::try_from(city.files.name.len())?;
        anyhow::Ok((results::thumbnail_json(&city)?, files))
    })
    .await
    .map_err(anyhow::Error::from)
    .flatten();
    let (json, files) = match read {
        Ok((json, files)) => (json, Some(files)),
        Err(error) => {
            tracing::warn!(result, %error, "could not work out a thumbnail");
            (String::new(), None)
        }
    };
    if let Err(error) = results::store_thumbnail(pool, result, &json, files).await {
        tracing::warn!(result, %error, "could not store a thumbnail");
    }
    Ok(Some(StoredThumbnail {
        thumbnail: Some(json),
        files,
    }))
}

/// A city as its card reads it.
fn city_json(city: City) -> CityJson {
    let result = city.result;
    let thumbnail = city
        .thumbnail
        .filter(|json| !json.is_empty())
        .and_then(|json| {
            serde_json::from_str(&json)
                .inspect_err(|error| tracing::warn!(result, %error, "could not read a thumbnail"))
                .ok()
        });
    CityJson {
        repo: format!("{}/{}", city.owner, city.name),
        featured: city.featured,
        built_at: city.built_at,
        files: city.files,
        thumbnail,
    }
}

/// The page, in brotli to a client that accepts it. No cache keeps it: a
/// city hidden or built a moment ago shows so at once.
async fn respond(cities: Vec<City>, next: Option<i64>, brotli: bool) -> anyhow::Result<Response> {
    let permit = COMPRESSING.acquire().await?;
    let bytes = tokio::task::spawn_blocking(move || {
        // Held to the end of the work, even if the browser leaves.
        let _permit = permit;
        let body = ListJson {
            cities: cities.into_iter().map(city_json).collect(),
            next,
        };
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
