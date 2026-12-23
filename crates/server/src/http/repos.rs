//! What a repository's page needs: its description, and its city. Both are
//! public. The city comes from the database alone, so a built city opens
//! even while GitHub does not answer.

use axum::Router;
use axum::body::Body;
use axum::extract::rejection::PathRejection;
use axum::extract::{Extension, Path, State};
use axum::http::header::{
    ACCEPT_ENCODING, CACHE_CONTROL, CONTENT_ENCODING, CONTENT_TYPE, ETAG, IF_NONE_MATCH,
    USER_AGENT, VARY,
};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use serde::Serialize;
use tokio::sync::Semaphore;

use super::AppState;
use super::{error, failed, github_refused, no_store};
use crate::github::RepoName;
use crate::queue::Analysis;
use crate::quota;
use crate::rate_limit::ClientKey;
use crate::store::results::{self, Built};
use crate::store::views;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/repos/{owner}/{repo}", get(describe))
        .route("/cities/{owner}/{repo}", get(city))
        .route("/cities/{owner}/{repo}/at/{sha}", get(city_at))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Described {
    repo: String,
    description: Option<String>,
    stars: u64,
    language: Option<String>,
    default_branch: String,
    head: Option<HeadJson>,
    city: Option<CityJson>,
    analysis: Option<AnalysisJson>,
    launch: Launch,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct HeadJson {
    sha: String,
    committed_at: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CityJson {
    sha: String,
    analyzer_version: String,
    built_at: String,
    /// The city of the last commit, by the running analyzer or a newer one.
    up_to_date: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct AnalysisJson {
    id: i64,
    state: &'static str,
    stage: Option<&'static str>,
    queued_at: String,
}

/// What anyone may know before clicking *Build*.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Launch {
    maintenance: Option<Maintenance>,
    site_limit_reached: bool,
    /// What building it will cost, when a run measured it; never a guess.
    cost: Option<quota::Estimate>,
}

#[derive(Debug, Serialize)]
struct Maintenance {
    until: Option<String>,
}

/// Describes a repository for its page: GitHub's details (kept a minute),
/// then, always fresh from the database, its city, its analysis under way,
/// and whether building is possible today.
async fn describe(
    State(state): State<AppState>,
    path: Result<Path<(String, String)>, PathRejection>,
) -> Response {
    let Some(repo) = repo_name(path) else {
        return invalid_repo();
    };
    let described = match state.descriptions.describe(&repo).await {
        Ok(described) => described,
        Err(github) => return github_refused(&github),
    };
    // The name as GitHub spells it, after a rename too.
    let repo = &described.repo;
    let (built, under_way, launch) = match from_database(&state, repo).await {
        Ok(read) => read,
        Err(cause) => return failed(&cause),
    };
    let head = described.head.as_ref();
    let body = Described {
        repo: repo.to_string(),
        city: built.map(|built| city_json(built, head.map(|head| head.sha.as_str()))),
        analysis: under_way.map(analysis_json),
        head: described.head.clone().map(|head| HeadJson {
            sha: head.sha,
            committed_at: head.committed_at,
        }),
        description: described.description,
        stars: described.stars,
        language: described.language,
        default_branch: described.default_branch,
        launch,
    };
    no_store(StatusCode::OK, body)
}

/// What the database says of a repository: never kept, it changes as
/// analyses run. One read after the other, so a visit takes one connection.
async fn from_database(
    state: &AppState,
    repo: &RepoName,
) -> anyhow::Result<(Option<Built>, Option<Analysis>, Launch)> {
    let built = results::latest_built(&state.pool, repo).await?;
    let under_way = state.queue.under_way_in(repo).await?;
    let maintenance = quota::maintenance(&state.pool).await?;
    let site_limit_reached = quota::site_limit_reached(&state.pool).await?;
    let cost = quota::estimate(&state.pool, repo).await?;
    let launch = Launch {
        maintenance: maintenance.map(|until| Maintenance { until }),
        site_limit_reached,
        cost,
    };
    Ok((built, under_way, launch))
}

fn city_json(built: Built, head_sha: Option<&str>) -> CityJson {
    // An empty repository has no last commit: no city is its city.
    let up_to_date = head_sha == Some(built.sha.as_str()) && !built.outdated;
    CityJson {
        sha: built.sha,
        analyzer_version: built.analyzer_version,
        built_at: built.built_at,
        up_to_date,
    }
}

fn analysis_json(analysis: Analysis) -> AnalysisJson {
    AnalysisJson {
        id: analysis.id.0,
        state: analysis.state.code(),
        stage: analysis.stage.map(|stage| stage.code()),
        queued_at: analysis.queued_at,
    }
}

/// Serves the latest city of a repository as stored: brotli to a client
/// that accepts it, plain JSON otherwise. Its tag names its commit and
/// analyzer, so a city seen again is not downloaded again, and a city built
/// again shows at once.
async fn city(
    State(state): State<AppState>,
    client: Option<Extension<ClientKey>>,
    request_headers: HeaderMap,
    path: Result<Path<(String, String)>, PathRejection>,
) -> Response {
    let Some(repo) = repo_name(path) else {
        return invalid_repo();
    };
    // The tag first, so a city seen already is not read from the database.
    let built = match results::latest_built(&state.pool, &repo).await {
        Ok(Some(built)) => built,
        Ok(None) => return no_city(),
        Err(cause) => return failed(&cause),
    };
    count_view(&state, client, &request_headers, &repo);
    if matches_tag(&request_headers, &tag(&built.sha, &built.analyzer_version)) {
        return not_modified(&tag(&built.sha, &built.analyzer_version));
    }
    let stored = match results::latest(&state.pool, &repo).await {
        Ok(Some(stored)) => stored,
        // Removed in between.
        Ok(None) => return no_city(),
        Err(cause) => return failed(&cause),
    };
    serve(&request_headers, stored).await
}

/// The city of one commit, for a link that names it: kept while the
/// retention keeps the commit, by whichever analyzer built it last.
async fn city_at(
    State(state): State<AppState>,
    client: Option<Extension<ClientKey>>,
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
    match results::at(&state.pool, &repo, &sha).await {
        Ok(Some(stored)) => {
            count_view(&state, client, &request_headers, &repo);
            serve(&request_headers, stored).await
        }
        Ok(None) => error(
            StatusCode::NOT_FOUND,
            "version_gone",
            "This version of the city is no longer kept.",
        ),
        Err(cause) => failed(&cause),
    }
}

/// Counts a view of the city of `repo`, once per visitor and day. A count
/// that fails is logged: the city opens all the same.
fn count_view(
    state: &AppState,
    client: Option<Extension<ClientKey>>,
    headers: &HeaderMap,
    repo: &RepoName,
) {
    let Some(Extension(client)) = client else {
        return;
    };
    let agent = headers
        .get(USER_AGENT)
        .map_or(&[][..], HeaderValue::as_bytes);
    if !state.views.first_today(client, agent, repo) {
        return;
    }
    // Written aside: a slow database, or the repository's row locked by an
    // analysis that stores its city, never holds the city back.
    let pool = state.pool.clone();
    let repo = repo.clone();
    tokio::spawn(async move {
        if let Err(cause) = views::count(&pool, &repo).await {
            tracing::warn!(error = %cause, "could not count a view of a city");
        }
    });
}

/// A full commit sha, in lower case; none for anything else.
pub(super) fn commit_sha(text: &str) -> Option<String> {
    (text.len() == 40 && text.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .then(|| text.to_ascii_lowercase())
}

/// A stored city as the client takes it: brotli when accepted, plain JSON
/// otherwise, or nothing when its tag is already in hand.
async fn serve(request_headers: &HeaderMap, stored: results::Stored) -> Response {
    let etag = tag(&stored.sha, &stored.analyzer_version);
    if matches_tag(request_headers, &etag) {
        return not_modified(&etag);
    }
    if accepts_brotli(request_headers) {
        return city_response(etag, Some("br"), stored.body);
    }
    // A few at a time: each takes a core and holds the whole JSON, and
    // anyone can ask.
    let Ok(_permit) = DECOMPRESSING.acquire().await else {
        return failed(&"the decompression semaphore is closed");
    };
    let body = stored.body;
    match tokio::task::spawn_blocking(move || results::decompress(&body)).await {
        Ok(Ok(json)) => city_response(etag, None, json),
        Ok(Err(cause)) => failed(&cause),
        Err(cause) => failed(&cause),
    }
}

/// Cities decompressed at once per instance, for clients without brotli.
static DECOMPRESSING: Semaphore = Semaphore::const_new(4);

fn city_response(etag: String, encoding: Option<&'static str>, body: Vec<u8>) -> Response {
    let mut response = Response::new(Body::from(body));
    let headers = response.headers_mut();
    headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    if let Some(encoding) = encoding {
        headers.insert(CONTENT_ENCODING, HeaderValue::from_static(encoding));
    }
    city_headers(headers, &etag);
    response
}

fn not_modified(etag: &str) -> Response {
    let mut response = StatusCode::NOT_MODIFIED.into_response();
    city_headers(response.headers_mut(), etag);
    response
}

/// Kept by the browser, but checked again before each use.
fn city_headers(headers: &mut HeaderMap, etag: &str) {
    headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    headers.insert(VARY, HeaderValue::from_static("Accept-Encoding"));
    if let Ok(etag) = HeaderValue::try_from(etag) {
        headers.insert(ETAG, etag);
    }
}

/// A weak tag: the same commit by the same analyzer is the same city, in
/// brotli or in plain JSON, which are not the same bytes.
fn tag(sha: &str, analyzer_version: &str) -> String {
    format!("W/\"{sha}-{analyzer_version}\"")
}

/// Whether `If-None-Match` names this tag, weak or strong, or `*`.
pub(super) fn matches_tag(headers: &HeaderMap, etag: &str) -> bool {
    headers
        .get_all(IF_NONE_MATCH)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .map(str::trim)
        .any(|candidate| candidate == "*" || opaque(candidate) == opaque(etag))
}

/// A tag without its weakness mark: `If-None-Match` compares weakly.
fn opaque(tag: &str) -> &str {
    tag.strip_prefix("W/").unwrap_or(tag)
}

/// Whether `Accept-Encoding` lists `br` with a weight above zero.
pub(super) fn accepts_brotli(headers: &HeaderMap) -> bool {
    headers
        .get_all(ACCEPT_ENCODING)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .any(|coding| {
            let mut parts = coding.split(';');
            let name = parts.next().unwrap_or_default().trim();
            let weight = parts
                .filter_map(|param| param.split_once('='))
                .filter(|(name, _)| name.trim().eq_ignore_ascii_case("q"))
                .find_map(|(_, q)| q.trim().parse::<f32>().ok())
                .unwrap_or(1.0);
            name.eq_ignore_ascii_case("br") && weight > 0.0
        })
}

fn repo_name(path: Result<Path<(String, String)>, PathRejection>) -> Option<RepoName> {
    let Path((owner, name)) = path.ok()?;
    RepoName::parse(&format!("{owner}/{name}")).ok()
}

pub(super) fn invalid_sha() -> Response {
    error(
        StatusCode::BAD_REQUEST,
        "invalid_sha",
        "Expected a commit as 40 hexadecimal characters.",
    )
}

pub(super) fn invalid_repo() -> Response {
    error(
        StatusCode::BAD_REQUEST,
        "invalid_repo",
        "Expected a GitHub repository as owner/name.",
    )
}

fn no_city() -> Response {
    error(
        StatusCode::NOT_FOUND,
        "not_found",
        "No city has been built for this repository.",
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn headers(name: axum::http::HeaderName, value: &'static str) -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert(name, HeaderValue::from_static(value));
        headers
    }

    #[test]
    fn a_commit_is_a_full_sha_in_any_case() {
        let sha = "0123456789abcdef0123456789abcdef01234567";
        assert_eq!(commit_sha(sha).as_deref(), Some(sha));
        assert_eq!(commit_sha(&sha.to_uppercase()).as_deref(), Some(sha));
        for refused in [
            "",
            "0123456",
            &sha[..39],
            &format!("{sha}0"),
            &sha.replace('0', "g"),
        ] {
            assert_eq!(commit_sha(refused), None, "{refused}");
        }
    }

    #[test]
    fn brotli_is_sent_only_when_accepted() {
        for accepted in ["br", "gzip, deflate, br, zstd", "BR;q=0.5", "*, br;q=1"] {
            assert!(
                accepts_brotli(&headers(ACCEPT_ENCODING, accepted)),
                "{accepted}"
            );
        }
        for refused in [
            "gzip",
            "br;q=0",
            "br; q=0.0",
            "br;Q=0",
            "brotli",
            "identity",
        ] {
            assert!(
                !accepts_brotli(&headers(ACCEPT_ENCODING, refused)),
                "{refused}"
            );
        }
        assert!(!accepts_brotli(&HeaderMap::new()));
    }

    #[test]
    fn a_tag_matches_among_others_weak_or_strong() {
        let etag = tag("abc", "0.21.0");
        assert_eq!(etag, "W/\"abc-0.21.0\"");
        for matching in ["W/\"abc-0.21.0\"", "\"x\", \"abc-0.21.0\"", "*"] {
            assert!(
                matches_tag(&headers(IF_NONE_MATCH, matching), &etag),
                "{matching}"
            );
        }
        for other in ["\"abc-0.20.0\"", "abc-0.21.0", ""] {
            assert!(
                !matches_tag(&headers(IF_NONE_MATCH, other), &etag),
                "{other}"
            );
        }
    }
}
