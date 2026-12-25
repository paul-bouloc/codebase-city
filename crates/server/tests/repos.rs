//! Describing a repository and serving its city over HTTP, against a real
//! Postgres (`just db-up`) and a fake GitHub.

// Test helpers are not `#[test]` functions, so clippy.toml does not cover them.
#![allow(clippy::unwrap_used)]

#[path = "support/fake_github.rs"]
mod fake_github;

use std::net::SocketAddr;
use std::path::Path;
use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::extract::connect_info::MockConnectInfo;
use axum::http::{HeaderMap, Request, StatusCode, header};
use fake_github::{FakeGithub, Reply, SHA};
use http_body_util::BodyExt;
use model::AnalysisResult;
use serde_json::Value;
use server::auth::Auth;
use server::github::{Descriptions, RepoName};
use server::http::limits::Limits;
use server::http::{AppState, router};
use server::queue::{Queue, QueueConfig, Submitted};
use server::rate_limit::ClientIp;
use server::store::results::{Dates, decompress, encode, save};
use server::views::Views;
use sqlx::PgPool;
use tower::ServiceExt;

const ORIGIN: &str = "http://localhost:8080";
const COMMITTED_AT: &str = "2026-11-20T09:15:00Z";
const OLDER_SHA: &str = "00000000000000000000000000000000000000aa";

fn details(name: &str) -> String {
    format!(
        r#"{{"full_name":"Acme/{name}","private":false,"default_branch":"main",
            "description":"A harbor for ships.","stargazers_count":1234,"language":"TypeScript"}}"#
    )
}

fn commits() -> Reply {
    Reply::Json(
        200,
        format!(r#"[{{"sha":"{SHA}","commit":{{"committer":{{"date":"{COMMITTED_AT}"}}}}}}]"#),
    )
}

/// A GitHub that knows `acme/harbor`, spelled `Acme/harbor`, at [`SHA`].
async fn github() -> FakeGithub {
    let github = FakeGithub::start().await;
    github.on("/repos/acme/harbor", [Reply::Json(200, details("harbor"))]);
    github.on("/repos/Acme/harbor/commits", [commits()]);
    github
}

struct Site {
    app: Router,
    queue: Queue,
}

/// The queue is never started: what is queued stays queued.
fn site(pool: &PgPool, github: &FakeGithub) -> Site {
    let queue = Queue::new(pool.clone(), github.client(None), QueueConfig::default());
    let auth = Arc::new(Auth::new(ORIGIN.into(), None));
    let web_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/web");
    let app = router(
        AppState {
            pool: pool.clone(),
            auth,
            queue: queue.clone(),
            descriptions: Descriptions::new(github.client(None)),
            limits: Limits::new(ClientIp::Connection),
            views: Views::default(),
            database_volume: None,
        },
        &web_dir,
    )
    .layer(MockConnectInfo(SocketAddr::from(([127, 0, 0, 1], 40_000))));
    Site { app, queue }
}

struct Answer {
    status: StatusCode,
    headers: HeaderMap,
    bytes: Vec<u8>,
}

impl Answer {
    fn json(&self) -> Value {
        serde_json::from_slice(&self.bytes).unwrap_or(Value::Null)
    }

    fn header(&self, name: header::HeaderName) -> Option<&str> {
        self.headers.get(name).map(|value| value.to_str().unwrap())
    }
}

async fn get(app: &Router, uri: &str, headers: &[(header::HeaderName, &str)]) -> Answer {
    let mut request = Request::get(uri);
    for (name, value) in headers {
        request = request.header(name, *value);
    }
    let response = app
        .clone()
        .oneshot(request.body(Body::empty()).unwrap())
        .await
        .unwrap();
    let status = response.status();
    let headers = response.headers().clone();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    Answer {
        status,
        headers,
        bytes: bytes.to_vec(),
    }
}

async fn describe(site: &Site, repo: &str) -> Answer {
    get(&site.app, &format!("/api/repos/{repo}"), &[]).await
}

fn result(sha: &str, analyzer_version: &str) -> AnalysisResult {
    let mut result: AnalysisResult = serde_json::from_str(include_str!(
        "../../../web/src/data/generated/sample-result.json"
    ))
    .unwrap();
    result.repo.owner = "Acme".to_owned();
    result.repo.name = "harbor".to_owned();
    result.sha = sha.to_owned();
    result.analyzer_version = analyzer_version.to_owned();
    result
}

async fn store(pool: &PgPool, sha: &str, analyzer_version: &str) -> AnalysisResult {
    let result = result(sha, analyzer_version);
    save(pool, &encode(&result).unwrap(), Dates::default())
        .await
        .unwrap();
    result
}

async fn setting(pool: &PgPool, key: &str, value: &str) {
    sqlx::query(
        "INSERT INTO settings (key, value) VALUES ($1, $2::jsonb)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
    )
    .bind(key)
    .bind(value)
    .execute(pool)
    .await
    .unwrap();
}

fn assert_refused(answer: &Answer, status: StatusCode, code: &str) {
    let body = answer.json();
    assert_eq!(
        (answer.status, body["code"].as_str()),
        (status, Some(code)),
        "{body}"
    );
}

#[sqlx::test]
async fn a_repository_never_built_is_described(pool: PgPool) {
    let github = github().await;
    let site = site(&pool, &github);

    let answer = describe(&site, "acme/harbor").await;

    assert_eq!(answer.status, StatusCode::OK);
    assert_eq!(answer.header(header::CACHE_CONTROL), Some("no-store"));
    let body = answer.json();
    assert_eq!(body["repo"], "Acme/harbor");
    assert_eq!(body["description"], "A harbor for ships.");
    assert_eq!(body["stars"], 1234);
    assert_eq!(body["language"], "TypeScript");
    assert_eq!(body["defaultBranch"], "main");
    assert_eq!(body["head"]["sha"], SHA);
    assert_eq!(body["head"]["committedAt"], COMMITTED_AT);
    assert_eq!(body["city"], Value::Null);
    assert_eq!(body["analysis"], Value::Null);
    assert_eq!(body["launch"]["maintenance"], Value::Null);
    assert_eq!(body["launch"]["siteLimitReached"], false);
    // Never measured: no figure, rather than a guess.
    assert_eq!(body["launch"]["cost"], Value::Null);
}

/// An analysis of `acme/harbor` whose run measured these sizes, or none,
/// `minutes_ago`, in `state`.
async fn measured(pool: &PgPool, sizes: Option<(u64, u64)>, state: &str, minutes_ago: i32) {
    let report = sizes.map(|(kept, unpacked)| {
        serde_json::json!({ "sizes": { "kept": kept, "unpacked": unpacked } }).to_string()
    });
    sqlx::query(
        r#"
        WITH repo AS (
            INSERT INTO repos (owner, name) VALUES ('acme', 'harbor')
            ON CONFLICT (lower(owner), lower(name)) DO UPDATE SET owner = EXCLUDED.owner
            RETURNING id
        )
        INSERT INTO analyses
            (repo_id, sha, committed_at, analyzer_version, state, error, queued_at, started_at,
             finished_at, report)
        SELECT id, md5(random()::text) || repeat('0', 8), now(), '1', $1,
            CASE WHEN $1 = 'failed' THEN 'too_many_files' END,
            now() - make_interval(mins => $2), now() - make_interval(mins => $2),
            now() - make_interval(mins => $2), $3::jsonb
        FROM repo
        "#,
    )
    .bind(state)
    .bind(minutes_ago)
    .bind(report)
    .execute(pool)
    .await
    .unwrap();
}

#[sqlx::test]
async fn the_cost_comes_from_the_last_run_that_measured_the_repository(pool: PgPool) {
    let github = github().await;
    let site = site(&pool, &github);
    const MB: u64 = 1024 * 1024;
    let cost = |answer: Answer| answer.json()["launch"]["cost"].clone();

    // Built long ago at 5 units.
    measured(
        &pool,
        Some((120 * MB, 2 * 1024 * MB + 300 * MB)),
        "done",
        600,
    )
    .await;
    assert_eq!(
        cost(describe(&site, "acme/harbor").await),
        serde_json::json!({ "units": 5, "about": true })
    );
    // Its code shrank since: a later run read it, then failed. It counts.
    measured(&pool, Some((MB, 10 * MB)), "failed", 60).await;
    assert_eq!(
        cost(describe(&site, "acme/harbor").await),
        serde_json::json!({ "units": 1, "about": false })
    );
    // A run from before reports, or that never read the archive, says nothing.
    measured(&pool, None, "failed", 1).await;
    assert_eq!(
        cost(describe(&site, "acme/harbor").await),
        serde_json::json!({ "units": 1, "about": false })
    );
}

#[sqlx::test]
async fn a_city_is_up_to_date_only_at_the_last_commit_by_a_current_analyzer(pool: PgPool) {
    let github = github().await;
    let site = site(&pool, &github);
    let up_to_date = |answer: &Answer| answer.json()["city"]["upToDate"].as_bool();

    // An older commit, by the running analyzer.
    store(&pool, OLDER_SHA, analyzer::ANALYZER_VERSION).await;
    let answer = describe(&site, "acme/harbor").await;
    assert_eq!(answer.json()["city"]["sha"], OLDER_SHA);
    assert_eq!(up_to_date(&answer), Some(false));

    // The last commit, by an older analyzer.
    store(&pool, SHA, "0.1.0").await;
    let answer = describe(&site, "acme/harbor").await;
    let body = answer.json();
    assert_eq!(body["city"]["sha"], SHA);
    assert_eq!(body["city"]["analyzerVersion"], "0.1.0");
    assert_eq!(up_to_date(&answer), Some(false));

    // The last commit, by the running analyzer.
    store(&pool, SHA, analyzer::ANALYZER_VERSION).await;
    let answer = describe(&site, "acme/harbor").await;
    let body = answer.json();
    assert_eq!(body["city"]["analyzerVersion"], analyzer::ANALYZER_VERSION);
    assert!(body["city"]["builtAt"].as_str().unwrap().ends_with('Z'));
    assert_eq!(up_to_date(&answer), Some(true));

    // The last commit, by a newer analyzer, as after a rollback.
    store(&pool, SHA, "999.0.0").await;
    let answer = describe(&site, "acme/harbor").await;
    assert_eq!(answer.json()["city"]["analyzerVersion"], "999.0.0");
    assert_eq!(up_to_date(&answer), Some(true));
}

#[sqlx::test]
async fn an_analysis_under_way_is_named(pool: PgPool) {
    let github = github().await;
    let site = site(&pool, &github);
    let (_, submitted) = site
        .queue
        .submit(&RepoName::parse("acme/harbor").unwrap())
        .await
        .unwrap();
    let Submitted::Queued(id) = submitted else {
        panic!("not queued");
    };

    let body = describe(&site, "acme/harbor").await.json();

    assert_eq!(body["analysis"]["id"], id.0);
    assert_eq!(body["analysis"]["state"], "queued");
    assert_eq!(body["analysis"]["stage"], Value::Null);
    assert!(body["analysis"]["queuedAt"].as_str().is_some());
}

#[sqlx::test]
async fn the_analysis_building_shows_before_one_queued_later(pool: PgPool) {
    let github = github().await;
    let site = site(&pool, &github);
    let (_, submitted) = site
        .queue
        .submit(&RepoName::parse("acme/harbor").unwrap())
        .await
        .unwrap();
    let Submitted::Queued(queued) = submitted else {
        panic!("not queued");
    };
    // An older commit, building since before the last one was queued.
    let building: i64 = sqlx::query_scalar(
        "INSERT INTO analyses (repo_id, sha, committed_at, analyzer_version, state, stage,
                               heartbeat_at, queued_at, started_at)
         SELECT repo_id, $1, committed_at, analyzer_version, 'building', 'analyzing',
                now(), queued_at - interval '1 minute', now()
         FROM analyses WHERE id = $2
         RETURNING id",
    )
    .bind(OLDER_SHA)
    .bind(queued.0)
    .fetch_one(&pool)
    .await
    .unwrap();

    let body = describe(&site, "acme/harbor").await.json();

    assert_eq!(body["analysis"]["id"], building);
    assert_eq!(body["analysis"]["state"], "building");
    assert_eq!(body["analysis"]["stage"], "analyzing");
}

#[sqlx::test]
async fn an_empty_repository_is_described_without_a_head(pool: PgPool) {
    let github = FakeGithub::start().await;
    github.on("/repos/acme/harbor", [Reply::Json(200, details("harbor"))]);
    github.on(
        "/repos/Acme/harbor/commits",
        [Reply::Json(
            409,
            r#"{"message":"Git Repository is empty."}"#.into(),
        )],
    );
    let site = site(&pool, &github);
    // A city of a commit since removed, as after a force push.
    store(&pool, OLDER_SHA, analyzer::ANALYZER_VERSION).await;

    let answer = describe(&site, "acme/harbor").await;

    assert_eq!(answer.status, StatusCode::OK);
    let body = answer.json();
    assert_eq!(body["stars"], 1234);
    assert_eq!(body["head"], Value::Null);
    assert_eq!(body["city"]["upToDate"], false);
}

#[sqlx::test]
async fn a_missing_and_a_private_repository_get_the_same_answer(pool: PgPool) {
    let github = github().await;
    github.on(
        "/repos/acme/secret",
        [Reply::Json(
            200,
            r#"{"full_name":"acme/secret","private":true,"default_branch":"main"}"#.into(),
        )],
    );
    let site = site(&pool, &github);

    let missing = describe(&site, "acme/missing").await;
    let private = describe(&site, "acme/secret").await;

    assert_refused(&missing, StatusCode::NOT_FOUND, "not_found");
    assert_refused(&private, StatusCode::NOT_FOUND, "not_found");
    assert_eq!(missing.bytes, private.bytes);
    assert!(github.requests("/repos/acme/secret/commits").is_empty());
}

#[sqlx::test]
async fn an_invalid_name_is_refused_before_github(pool: PgPool) {
    let github = github().await;
    let site = site(&pool, &github);

    for invalid in ["acme/..", "ac_me/harbor", "acme/har%20bor"] {
        assert_refused(
            &describe(&site, invalid).await,
            StatusCode::BAD_REQUEST,
            "invalid_repo",
        );
        assert_refused(
            &get(&site.app, &format!("/api/cities/{invalid}"), &[]).await,
            StatusCode::BAD_REQUEST,
            "invalid_repo",
        );
    }
    assert_eq!(github.total_requests(), 0);
}

#[sqlx::test]
async fn github_down_or_rate_limited_answers_at_once(pool: PgPool) {
    let github = FakeGithub::start().await;
    github.on("/repos/acme/down", [Reply::text(502, "Bad Gateway")]);
    github.on(
        "/repos/acme/limited",
        [Reply::Text {
            status: 403,
            content_type: "application/json",
            body: r#"{"message":"API rate limit exceeded"}"#.into(),
            headers: vec![
                ("x-ratelimit-remaining", "0".into()),
                ("x-ratelimit-reset", "9999999999".into()),
            ],
        }],
    );
    let site = site(&pool, &github);

    let started = std::time::Instant::now();
    let down = describe(&site, "acme/down").await;
    let limited = describe(&site, "acme/limited").await;

    assert_refused(&down, StatusCode::SERVICE_UNAVAILABLE, "github_unavailable");
    assert_refused(
        &limited,
        StatusCode::SERVICE_UNAVAILABLE,
        "github_unavailable",
    );
    assert_eq!(github.requests("/repos/acme/limited").len(), 1);
    assert!(started.elapsed() < std::time::Duration::from_secs(5));
}

#[sqlx::test]
async fn maintenance_and_the_site_cap_are_told_to_anyone(pool: PgPool) {
    let github = github().await;
    let site = site(&pool, &github);

    setting(&pool, "maintenance", r#"{"until":"2026-11-29T15:00:00Z"}"#).await;
    let body = describe(&site, "acme/harbor").await.json();
    assert_eq!(
        body["launch"]["maintenance"]["until"],
        "2026-11-29T15:00:00Z"
    );

    setting(&pool, "maintenance", r#"{"until":null}"#).await;
    // One unit a day, launched already.
    setting(&pool, "quota_site_day", "1").await;
    sqlx::query(
        "WITH repo AS (INSERT INTO repos (owner, name) VALUES ('acme', 'other') RETURNING id)
         INSERT INTO analyses (repo_id, sha, committed_at, analyzer_version, cost)
         SELECT id, repeat('a', 40), now(), '1.0.0', 1 FROM repo",
    )
    .execute(&pool)
    .await
    .unwrap();
    let body = describe(&site, "acme/harbor").await.json();
    let maintenance = body["launch"]["maintenance"].as_object().unwrap();
    assert_eq!(maintenance.get("until"), Some(&Value::Null));
    assert_eq!(body["launch"]["siteLimitReached"], true);
}

#[sqlx::test]
async fn descriptions_and_failures_are_kept_but_not_the_database_part(pool: PgPool) {
    let github = github().await;
    let site = site(&pool, &github);

    // Kept, under any spelling.
    let first = describe(&site, "acme/harbor").await.json();
    assert_eq!(first["analysis"], Value::Null);
    site.queue
        .submit(&RepoName::parse("acme/harbor").unwrap())
        .await
        .unwrap();
    let before = github.total_requests();
    let second = describe(&site, "ACME/Harbor").await.json();
    assert_eq!(github.total_requests(), before);
    assert_eq!(second["repo"], "Acme/harbor");
    // The database is read again.
    assert_eq!(second["analysis"]["state"], "queued");

    // A failure is kept a few seconds only: the next visit gets it at once,
    // without asking GitHub again. Its expiry is tested with the cache.
    github.on("/repos/acme/flaky", [Reply::text(502, "Bad Gateway")]);
    let failed = describe(&site, "acme/flaky").await;
    assert_refused(
        &failed,
        StatusCode::SERVICE_UNAVAILABLE,
        "github_unavailable",
    );
    // Tried twice, as for any page.
    assert_eq!(github.requests("/repos/acme/flaky").len(), 2);
    github.on("/repos/acme/flaky", [Reply::Json(200, details("flaky"))]);
    let again = describe(&site, "acme/flaky").await;
    assert_refused(
        &again,
        StatusCode::SERVICE_UNAVAILABLE,
        "github_unavailable",
    );
    assert_eq!(github.requests("/repos/acme/flaky").len(), 2);

    // A missing repository is kept.
    describe(&site, "acme/missing").await;
    describe(&site, "acme/missing").await;
    assert_eq!(github.requests("/repos/acme/missing").len(), 1);
}

#[sqlx::test]
async fn a_city_is_served_as_stored_or_decompressed(pool: PgPool) {
    let github = github().await;
    let site = site(&pool, &github);
    let stored = store(&pool, SHA, analyzer::ANALYZER_VERSION).await;
    let expected = serde_json::to_value(&stored).unwrap();
    let etag = format!("W/\"{SHA}-{}\"", analyzer::ANALYZER_VERSION);

    let brotli = get(
        &site.app,
        "/api/cities/acme/HARBOR",
        &[(header::ACCEPT_ENCODING, "gzip, br")],
    )
    .await;
    assert_eq!(brotli.status, StatusCode::OK);
    assert_eq!(brotli.header(header::CONTENT_ENCODING), Some("br"));
    assert_eq!(
        brotli.header(header::CONTENT_TYPE),
        Some("application/json")
    );
    assert_eq!(brotli.header(header::ETAG), Some(etag.as_str()));
    assert_eq!(brotli.header(header::CACHE_CONTROL), Some("no-cache"));
    assert_eq!(brotli.header(header::VARY), Some("Accept-Encoding"));
    let json: Value = serde_json::from_slice(&decompress(&brotli.bytes).unwrap()).unwrap();
    assert_eq!(json, expected);

    let plain = get(&site.app, "/api/cities/acme/harbor", &[]).await;
    assert_eq!(plain.status, StatusCode::OK);
    assert_eq!(plain.header(header::CONTENT_ENCODING), None);
    assert_eq!(plain.header(header::ETAG), Some(etag.as_str()));
    assert_eq!(plain.json(), expected);

    let again = get(
        &site.app,
        "/api/cities/acme/harbor",
        &[(header::IF_NONE_MATCH, &etag)],
    )
    .await;
    assert_eq!(again.status, StatusCode::NOT_MODIFIED);
    assert!(again.bytes.is_empty());
    assert_eq!(again.header(header::ETAG), Some(etag.as_str()));

    // Built again by a newer analyzer: the old tag no longer matches.
    store(&pool, SHA, "999.0.0").await;
    let rebuilt = get(
        &site.app,
        "/api/cities/acme/harbor",
        &[(header::IF_NONE_MATCH, &etag)],
    )
    .await;
    assert_eq!(rebuilt.status, StatusCode::OK);
    assert_eq!(
        rebuilt.header(header::ETAG),
        Some(format!("W/\"{SHA}-999.0.0\"").as_str())
    );

    assert_eq!(github.total_requests(), 0);
}

#[sqlx::test]
async fn a_repository_without_a_city_has_none_to_serve(pool: PgPool) {
    let github = github().await;
    let site = site(&pool, &github);

    let answer = get(&site.app, "/api/cities/acme/harbor", &[]).await;

    assert_refused(&answer, StatusCode::NOT_FOUND, "not_found");
    assert_eq!(github.total_requests(), 0);
}

#[sqlx::test]
async fn a_shared_link_opens_the_city_of_its_commit(pool: PgPool) {
    let github = github().await;
    let site = site(&pool, &github);
    let older = result(OLDER_SHA, "0.0.1");
    save(
        &pool,
        &encode(&older).unwrap(),
        Dates {
            requested_at: Some("2026-11-01T00:00:00Z"),
            ..Dates::default()
        },
    )
    .await
    .unwrap();
    store(&pool, SHA, analyzer::ANALYZER_VERSION).await;
    let etag = format!("W/\"{OLDER_SHA}-0.0.1\"");

    // An older commit by an older analyzer still opens: a link names a commit.
    let answer = get(
        &site.app,
        &format!("/api/cities/acme/harbor/at/{OLDER_SHA}"),
        &[],
    )
    .await;
    assert_eq!(answer.status, StatusCode::OK);
    assert_eq!(answer.json(), serde_json::to_value(&older).unwrap());
    assert_eq!(answer.header(header::ETAG), Some(etag.as_str()));
    assert_eq!(answer.header(header::CACHE_CONTROL), Some("no-cache"));

    let brotli = get(
        &site.app,
        &format!("/api/cities/Acme/harbor/at/{}", OLDER_SHA.to_uppercase()),
        &[(header::ACCEPT_ENCODING, "br")],
    )
    .await;
    assert_eq!(brotli.status, StatusCode::OK);
    assert_eq!(brotli.header(header::CONTENT_ENCODING), Some("br"));

    let again = get(
        &site.app,
        &format!("/api/cities/acme/harbor/at/{OLDER_SHA}"),
        &[(header::IF_NONE_MATCH, &etag)],
    )
    .await;
    assert_eq!(again.status, StatusCode::NOT_MODIFIED);
    assert!(again.bytes.is_empty());

    assert_eq!(github.total_requests(), 0);
}

#[sqlx::test]
async fn a_commit_past_the_retention_is_gone(pool: PgPool) {
    let github = github().await;
    let site = site(&pool, &github);
    setting(&pool, "results_kept_per_repo", "1").await;
    save(
        &pool,
        &encode(&result(OLDER_SHA, analyzer::ANALYZER_VERSION)).unwrap(),
        Dates {
            requested_at: Some("2026-11-01T00:00:00Z"),
            ..Dates::default()
        },
    )
    .await
    .unwrap();
    store(&pool, SHA, analyzer::ANALYZER_VERSION).await;

    let gone = get(
        &site.app,
        &format!("/api/cities/acme/harbor/at/{OLDER_SHA}"),
        &[],
    )
    .await;
    assert_refused(&gone, StatusCode::NOT_FOUND, "version_gone");
    let never = get(
        &site.app,
        &format!("/api/cities/acme/elsewhere/at/{SHA}"),
        &[],
    )
    .await;
    assert_refused(&never, StatusCode::NOT_FOUND, "version_gone");
    let kept = get(&site.app, &format!("/api/cities/acme/harbor/at/{SHA}"), &[]).await;
    assert_eq!(kept.status, StatusCode::OK);
}

#[sqlx::test]
async fn a_link_without_a_full_commit_is_refused(pool: PgPool) {
    let github = github().await;
    let site = site(&pool, &github);
    store(&pool, SHA, analyzer::ANALYZER_VERSION).await;

    for sha in [&SHA[..7], "main", &SHA.replace('0', "z")] {
        let answer = get(&site.app, &format!("/api/cities/acme/harbor/at/{sha}"), &[]).await;
        assert_refused(&answer, StatusCode::BAD_REQUEST, "invalid_sha");
    }
    let bad_name = get(
        &site.app,
        &format!("/api/cities/ac_me/harbor/at/{SHA}"),
        &[],
    )
    .await;
    assert_refused(&bad_name, StatusCode::BAD_REQUEST, "invalid_repo");
}

fn preview_uri(sha: &str) -> String {
    format!("/api/cities/acme/harbor/at/{sha}/preview.png")
}

/// The page of `path`, as HTML.
async fn page(site: &Site, path: &str) -> String {
    let answer = get(&site.app, path, &[]).await;
    assert_eq!(answer.status, StatusCode::OK, "{path}");
    // `/` is `index.html` itself, served as a file.
    let content_type = answer.header(header::CONTENT_TYPE).unwrap_or_default();
    assert!(
        content_type.starts_with("text/html"),
        "{path}: {content_type}"
    );
    String::from_utf8(answer.bytes).unwrap()
}

#[sqlx::test]
async fn the_preview_of_a_commit_is_served_and_kept_a_day(pool: PgPool) {
    let github = github().await;
    let site = site(&pool, &github);
    let result = result(SHA, analyzer::ANALYZER_VERSION);
    let encoded = encode(&result)
        .unwrap()
        .with_preview(Some(server::preview::png(&result).unwrap()));
    save(&pool, &encoded, Dates::default()).await.unwrap();

    let answer = get(&site.app, &preview_uri(&SHA.to_uppercase()), &[]).await;
    assert_eq!(answer.status, StatusCode::OK);
    assert_eq!(answer.header(header::CONTENT_TYPE), Some("image/png"));
    assert_eq!(
        answer.header(header::CACHE_CONTROL),
        Some("public, max-age=86400")
    );
    assert!(answer.bytes.starts_with(b"\x89PNG"));
    let etag = answer.header(header::ETAG).unwrap().to_owned();
    assert_eq!(
        etag,
        format!("\"preview-{SHA}-{}\"", analyzer::ANALYZER_VERSION)
    );

    let again = get(
        &site.app,
        &preview_uri(SHA),
        &[(header::IF_NONE_MATCH, &etag)],
    )
    .await;
    assert_eq!(again.status, StatusCode::NOT_MODIFIED);
    assert!(again.bytes.is_empty());
}

#[sqlx::test]
async fn a_preview_never_drawn_is_drawn_once_when_first_asked_for(pool: PgPool) {
    let github = github().await;
    let site = site(&pool, &github);
    // Stored without its preview, as before previews existed.
    store(&pool, SHA, analyzer::ANALYZER_VERSION).await;
    let repo = RepoName::parse("acme/harbor").unwrap();
    let missing = server::store::results::preview_at(&pool, &repo, SHA)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(missing.preview, None);

    // Asked for at once: each answer is what the one drawing stored.
    let uri = preview_uri(SHA);
    let answers = futures_util::future::join_all((0..4).map(|_| get(&site.app, &uri, &[]))).await;
    let stored = server::store::results::preview_at(&pool, &repo, SHA)
        .await
        .unwrap()
        .unwrap()
        .preview
        .unwrap();
    assert!(stored.starts_with(b"\x89PNG"));
    for answer in &answers {
        assert_eq!(answer.status, StatusCode::OK);
        assert_eq!(answer.bytes, stored);
    }

    // Never drawn again: what is stored is served.
    sqlx::query("UPDATE results SET preview = 'stored'::bytea")
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(get(&site.app, &uri, &[]).await.bytes, b"stored");
}

#[sqlx::test]
async fn a_preview_that_cannot_be_drawn_is_not_tried_again(pool: PgPool) {
    let github = github().await;
    let site = site(&pool, &github);
    store(&pool, SHA, analyzer::ANALYZER_VERSION).await;
    // A body that no longer reads.
    sqlx::query("UPDATE results SET body = 'not brotli'::bytea")
        .execute(&pool)
        .await
        .unwrap();

    for _ in 0..2 {
        assert_refused(
            &get(&site.app, &preview_uri(SHA), &[]).await,
            StatusCode::NOT_FOUND,
            "no_preview",
        );
    }
    let marked: Option<Vec<u8>> = sqlx::query_scalar("SELECT preview FROM results")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(marked, Some(Vec::new()));

    // Saved again, the city is drawn again.
    store(&pool, SHA, analyzer::ANALYZER_VERSION).await;
    let answer = get(&site.app, &preview_uri(SHA), &[]).await;
    assert_eq!(answer.status, StatusCode::OK);
}

#[sqlx::test]
async fn a_preview_needs_a_kept_commit(pool: PgPool) {
    let github = github().await;
    let site = site(&pool, &github);
    store(&pool, SHA, analyzer::ANALYZER_VERSION).await;
    assert_refused(
        &get(&site.app, &preview_uri(OLDER_SHA), &[]).await,
        StatusCode::NOT_FOUND,
        "version_gone",
    );
    assert_refused(
        &get(&site.app, &preview_uri("0123456"), &[]).await,
        StatusCode::BAD_REQUEST,
        "invalid_sha",
    );
    assert_refused(
        &get(
            &site.app,
            &format!("/api/cities/acme/har%20bor/at/{SHA}/preview.png"),
            &[],
        )
        .await,
        StatusCode::BAD_REQUEST,
        "invalid_repo",
    );
}

#[sqlx::test]
async fn a_city_s_page_tells_the_networks_its_name_and_image(pool: PgPool) {
    let github = github().await;
    let site = site(&pool, &github);
    store(&pool, OLDER_SHA, analyzer::ANALYZER_VERSION).await;
    let latest = store(&pool, SHA, analyzer::ANALYZER_VERSION).await;
    let summary = server::preview::Summary::of(&latest);

    let html = page(&site, "/acme/harbor").await;
    assert!(!html.contains("<title>fixture</title>"), "{html}");
    for expected in [
        "<title>Acme/harbor · Codebase City</title>".to_owned(),
        format!(
            r#"<meta property="og:description" content="{}" />"#,
            summary.description()
        ),
        format!(r#"<meta property="og:url" content="{ORIGIN}/Acme/harbor" />"#),
        format!(
            r#"<meta property="og:image" content="{ORIGIN}/api/cities/Acme/harbor/at/{SHA}/preview.png" />"#
        ),
    ] {
        assert!(html.contains(&expected), "{expected}\n{html}");
    }
    assert!(html.contains(r#"<div id="root"></div>"#));

    // A shared link names its commit, and so does its image.
    let html = page(&site, &format!("/acme/harbor/at/{OLDER_SHA}")).await;
    assert!(html.contains(&format!(
        r#"<meta property="og:url" content="{ORIGIN}/Acme/harbor/at/{OLDER_SHA}" />"#
    )));
    assert!(html.contains(&format!("/at/{OLDER_SHA}/preview.png")));
}

#[sqlx::test]
async fn other_pages_are_the_plain_index(pool: PgPool) {
    let github = github().await;
    let site = site(&pool, &github);
    store(&pool, SHA, analyzer::ANALYZER_VERSION).await;
    for path in [
        "/",
        "/account",
        "/acme/other",
        &format!("/acme/harbor/at/{OLDER_SHA}"),
        "/acme/harbor/at/0123456",
        "/acme/harbor/tree/main",
    ] {
        let html = page(&site, path).await;
        assert!(html.contains("<title>fixture</title>"), "{path}: {html}");
        assert!(!html.contains("og:"), "{path}");
    }
    // Files are still served as they are.
    let answer = get(&site.app, "/assets/app.js", &[]).await;
    assert_eq!(answer.status, StatusCode::OK);
}

#[sqlx::test]
async fn a_missing_file_of_the_app_is_not_a_repository(pool: PgPool) {
    let github = github().await;
    let site = site(&pool, &github);
    // A city whose owner is named like the app's folder.
    let mut result = result(SHA, analyzer::ANALYZER_VERSION);
    result.repo.owner = "assets".to_owned();
    result.repo.name = "old.js".to_owned();
    save(&pool, &encode(&result).unwrap(), Dates::default())
        .await
        .unwrap();
    let html = page(&site, "/assets/old.js").await;
    assert!(html.contains("<title>fixture</title>"), "{html}");
}

#[sqlx::test]
async fn a_page_is_served_without_tags_when_the_database_is_gone(pool: PgPool) {
    let github = github().await;
    let site = site(&pool, &github);
    store(&pool, SHA, analyzer::ANALYZER_VERSION).await;
    pool.close().await;
    let html = page(&site, "/acme/harbor").await;
    assert!(html.contains("<title>fixture</title>"), "{html}");
}

#[sqlx::test]
async fn a_page_past_its_limit_is_served_without_tags(pool: PgPool) {
    let github = github().await;
    let site = site(&pool, &github);
    store(&pool, SHA, analyzer::ANALYZER_VERSION).await;
    // The `api` bucket holds 60 at once.
    for _ in 0..60 {
        assert!(page(&site, "/acme/harbor").await.contains("og:image"));
    }
    let html = page(&site, "/acme/harbor").await;
    assert!(html.contains("<title>fixture</title>"), "{html}");
    assert!(!html.contains("og:"));
}
