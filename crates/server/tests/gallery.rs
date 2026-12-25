//! The gallery of the home page (`/api/gallery`), against a real Postgres.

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
use fake_github::FakeGithub;
use http_body_util::BodyExt;
use model::AnalysisResult;
use serde_json::Value;
use server::auth::Auth;
use server::github::Descriptions;
use server::http::limits::Limits;
use server::http::{AppState, router};
use server::queue::{Queue, QueueConfig};
use server::rate_limit::ClientIp;
use server::store::results::{Dates, decompress, encode, save};
use server::views::Views;
use sqlx::PgPool;
use tower::ServiceExt;

async fn app(pool: &PgPool) -> Router {
    let github = FakeGithub::start().await;
    let web_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/web");
    router(
        AppState {
            pool: pool.clone(),
            auth: Arc::new(Auth::new("http://localhost:8080".into(), None)),
            queue: Queue::new(pool.clone(), github.client(None), QueueConfig::default()),
            descriptions: Descriptions::new(github.client(None)),
            limits: Limits::new(ClientIp::Connection),
            views: Views::default(),
            database_volume: None,
        },
        &web_dir,
    )
    .layer(MockConnectInfo(SocketAddr::from(([127, 0, 0, 1], 40_000))))
}

fn sha(n: u8) -> String {
    format!("{n:02x}").repeat(20)
}

/// Stores a city of `repo`, built `minutes_ago`.
async fn store(pool: &PgPool, repo: &str, minutes_ago: i32) {
    store_at(pool, repo, &sha(1), minutes_ago).await;
}

async fn store_at(pool: &PgPool, repo: &str, sha: &str, minutes_ago: i32) {
    let mut result: AnalysisResult = serde_json::from_str(include_str!(
        "../../../web/src/data/generated/sample-result.json"
    ))
    .unwrap();
    let (owner, name) = repo.split_once('/').unwrap();
    owner.clone_into(&mut result.repo.owner);
    name.clone_into(&mut result.repo.name);
    sha.clone_into(&mut result.sha);
    analyzer::ANALYZER_VERSION.clone_into(&mut result.analyzer_version);
    save(pool, &encode(&result).unwrap(), Dates::default())
        .await
        .unwrap();
    sqlx::query(
        "UPDATE results SET created_at = now() - $3 * interval '1 minute',
                            requested_at = now() - $3 * interval '1 minute'
         FROM repos
         WHERE repos.id = repo_id AND owner || '/' || name = $1 AND sha = $2",
    )
    .bind(repo)
    .bind(sha)
    .bind(minutes_ago)
    .execute(pool)
    .await
    .unwrap();
}

async fn viewed(pool: &PgPool, repo: &str, views: i32, days_ago: i32) {
    sqlx::query(
        "INSERT INTO repo_views (repo_id, day, views)
         SELECT id, (now() AT TIME ZONE 'UTC')::date - $2, $3 FROM repos
         WHERE owner || '/' || name = $1",
    )
    .bind(repo)
    .bind(days_ago)
    .bind(views)
    .execute(pool)
    .await
    .unwrap();
}

async fn featured(pool: &PgPool, repo: &str, rank: i32) {
    sqlx::query("UPDATE repos SET featured_rank = $2 WHERE owner || '/' || name = $1")
        .bind(repo)
        .bind(rank)
        .execute(pool)
        .await
        .unwrap();
}

async fn answer(app: &Router, uri: &str, brotli: bool) -> (StatusCode, HeaderMap, Vec<u8>) {
    let mut request = Request::get(uri);
    if brotli {
        request = request.header(header::ACCEPT_ENCODING, "gzip, br");
    }
    let response = app
        .clone()
        .oneshot(request.body(Body::empty()).unwrap())
        .await
        .unwrap();
    let (status, headers) = (response.status(), response.headers().clone());
    let body = response.into_body().collect().await.unwrap().to_bytes();
    (status, headers, body.to_vec())
}

async fn page(app: &Router, uri: &str) -> Value {
    let (status, _, body) = answer(app, uri, false).await;
    assert_eq!(status, StatusCode::OK, "{uri}");
    serde_json::from_slice(&body).unwrap()
}

fn repos(page: &Value) -> Vec<&str> {
    page["cities"]
        .as_array()
        .unwrap()
        .iter()
        .map(|city| city["repo"].as_str().unwrap())
        .collect()
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn popular_puts_the_featured_first_then_the_most_viewed(pool: PgPool) {
    let app = app(&pool).await;
    store(&pool, "acme/quiet", 5).await;
    store(&pool, "acme/quiet-newer", 1).await;
    store(&pool, "acme/seen", 50).await;
    store(&pool, "acme/seen-long-ago", 60).await;
    store(&pool, "acme/star-two", 70).await;
    store(&pool, "acme/star-one", 80).await;
    viewed(&pool, "acme/seen", 2, 0).await;
    viewed(&pool, "acme/seen", 3, 29).await;
    // Past the 30 days.
    viewed(&pool, "acme/seen-long-ago", 900, 30).await;
    featured(&pool, "acme/star-one", 1).await;
    featured(&pool, "acme/star-two", 2).await;

    let popular = page(&app, "/api/gallery").await;
    assert_eq!(
        repos(&popular),
        [
            "acme/star-one",
            "acme/star-two",
            "acme/seen",
            "acme/quiet-newer",
            "acme/quiet",
            "acme/seen-long-ago",
        ]
    );
    assert_eq!(popular["next"], Value::Null);
    assert_eq!(popular["cities"][0]["featured"], true);
    assert_eq!(popular["cities"][2]["featured"], false);

    let recent = page(&app, "/api/gallery?sort=recent").await;
    assert_eq!(
        repos(&recent),
        [
            "acme/quiet-newer",
            "acme/quiet",
            "acme/seen",
            "acme/seen-long-ago",
            "acme/star-two",
            "acme/star-one",
        ]
    );
    assert_eq!(recent["cities"][5]["featured"], true);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_hidden_or_unreadable_city_never_shows(pool: PgPool) {
    let app = app(&pool).await;
    store(&pool, "acme/harbor", 1).await;
    store(&pool, "acme/secret", 1).await;
    store(&pool, "acme/older", 1).await;
    featured(&pool, "acme/secret", 1).await;
    sqlx::query("UPDATE repos SET hidden = true WHERE name = 'secret'")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "UPDATE results SET format_version = 1 FROM repos
         WHERE repos.id = repo_id AND name = 'older'",
    )
    .execute(&pool)
    .await
    .unwrap();

    for uri in ["/api/gallery", "/api/gallery?sort=recent"] {
        assert_eq!(repos(&page(&app, uri).await), ["acme/harbor"], "{uri}");
    }
    assert!(repos(&page(&app, "/api/gallery?q=secret").await).is_empty());
    // Its link still opens.
    let (status, _, _) = answer(&app, "/api/cities/acme/secret", false).await;
    assert_eq!(status, StatusCode::OK);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_city_of_several_commits_shows_once_as_its_page_opens_it(pool: PgPool) {
    let app = app(&pool).await;
    store_at(&pool, "acme/harbor", &sha(1), 600).await;
    store_at(&pool, "acme/harbor", &sha(2), 10).await;
    let listed = page(&app, "/api/gallery").await;
    assert_eq!(repos(&listed), ["acme/harbor"]);
    let newest: String = sqlx::query_scalar(
        r#"SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
           FROM results WHERE sha = $1"#,
    )
    .bind(sha(2))
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(listed["cities"][0]["builtAt"], newest);

    // The commit asked for last, even if it was built first.
    sqlx::query("UPDATE results SET requested_at = now() WHERE sha = $1")
        .bind(sha(1))
        .execute(&pool)
        .await
        .unwrap();
    let (_, _, opened) = answer(&app, "/api/cities/acme/harbor", false).await;
    let opened: Value = serde_json::from_slice(&opened).unwrap();
    assert_eq!(opened["sha"], sha(1));
    let relisted = page(&app, "/api/gallery").await;
    assert_ne!(relisted["cities"][0]["builtAt"], newest);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn the_filter_takes_its_text_literally(pool: PgPool) {
    let app = app(&pool).await;
    store(&pool, "acme/harbor_one", 1).await;
    store(&pool, "acme/harborXone", 2).await;
    store(&pool, "other/pier", 3).await;

    for (query, expected) in [
        ("r_o", vec!["acme/harbor_one"]),
        ("%25", vec![]),
        ("ME%2FHARBOR", vec!["acme/harbor_one", "acme/harborXone"]),
        ("%20pier%20", vec!["other/pier"]),
        (
            "%20",
            vec!["acme/harbor_one", "acme/harborXone", "other/pier"],
        ),
    ] {
        let listed = page(&app, &format!("/api/gallery?q={query}")).await;
        assert_eq!(repos(&listed), expected, "{query}");
    }
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn pages_hold_eight_cities_then_twelve(pool: PgPool) {
    let app = app(&pool).await;
    for n in 0..21 {
        store(&pool, &format!("acme/city-{n:02}"), n).await;
    }
    let first = page(&app, "/api/gallery?sort=recent").await;
    assert_eq!(repos(&first).len(), 8);
    assert_eq!(first["next"], 8);
    let second = page(&app, "/api/gallery?sort=recent&offset=8").await;
    assert_eq!(repos(&second).len(), 12);
    assert_eq!(second["next"], 20);
    let last = page(&app, "/api/gallery?sort=recent&offset=20").await;
    assert_eq!(repos(&last), ["acme/city-20"]);
    assert_eq!(last["next"], Value::Null);
    let past = page(&app, "/api/gallery?sort=recent&offset=99").await;
    assert!(repos(&past).is_empty());
    assert_eq!(past["next"], Value::Null);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn parameters_that_make_no_sense_are_refused(pool: PgPool) {
    let app = app(&pool).await;
    let long = format!("q={}", "a".repeat(500));
    for query in [
        "sort=views",
        "offset=-1",
        "offset=x",
        "offset=9999999",
        "q=%00",
        &long,
    ] {
        let (status, _, body) = answer(&app, &format!("/api/gallery?{query}"), false).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{query}");
        let body: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(body["code"], "invalid_filter");
    }
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_card_has_its_map_in_brotli_or_not(pool: PgPool) {
    let app = app(&pool).await;
    store(&pool, "acme/harbor", 1).await;
    let (_, headers, plain) = answer(&app, "/api/gallery", false).await;
    assert!(!headers.contains_key(header::CONTENT_ENCODING));
    assert_eq!(headers[header::CACHE_CONTROL], "no-store");
    let (_, headers, packed) = answer(&app, "/api/gallery", true).await;
    assert_eq!(headers[header::CONTENT_ENCODING], "br");
    assert_eq!(headers[header::VARY], "Accept-Encoding");
    assert_eq!(decompress(&packed).unwrap(), plain);

    let listed: Value = serde_json::from_slice(&plain).unwrap();
    let city = &listed["cities"][0];
    let files = city["files"].as_u64().unwrap();
    assert!(files > 0);
    let map = &city["thumbnail"]["map"];
    assert_eq!(map["buildings"].as_array().unwrap().len() as u64, files);
    assert!(
        !city["thumbnail"]["languages"]
            .as_array()
            .unwrap()
            .is_empty()
    );
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_result_stored_without_a_thumbnail_gets_one_once(pool: PgPool) {
    let app = app(&pool).await;
    store(&pool, "acme/harbor", 1).await;
    let stored = page(&app, "/api/gallery").await;
    sqlx::query("UPDATE results SET thumbnail = NULL, file_count = NULL")
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(page(&app, "/api/gallery").await, stored);
    let kept: Option<String> = sqlx::query_scalar("SELECT thumbnail FROM results")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(kept.is_some_and(|json| !json.is_empty()));
    // The count of files too.
    assert_eq!(page(&app, "/api/gallery").await, stored);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_result_that_cannot_be_read_keeps_the_others_shown(pool: PgPool) {
    let app = app(&pool).await;
    store(&pool, "acme/harbor", 1).await;
    store(&pool, "acme/pier", 2).await;
    sqlx::query(
        "UPDATE results SET thumbnail = NULL, file_count = NULL, body = 'broken'::bytea
         FROM repos WHERE repos.id = repo_id AND name = 'pier'",
    )
    .execute(&pool)
    .await
    .unwrap();
    let listed = page(&app, "/api/gallery").await;
    assert_eq!(repos(&listed), ["acme/harbor", "acme/pier"]);
    assert!(listed["cities"][0]["files"].as_u64().is_some());
    assert!(listed["cities"][0]["thumbnail"].is_object());
    // An unknown count is not a count of 0.
    assert_eq!(listed["cities"][1]["files"], Value::Null);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_result_that_cannot_be_read_shows_without_a_map(pool: PgPool) {
    let app = app(&pool).await;
    store(&pool, "acme/harbor", 1).await;
    sqlx::query("UPDATE results SET thumbnail = NULL, body = 'broken'::bytea")
        .execute(&pool)
        .await
        .unwrap();
    for _ in 0..2 {
        let listed = page(&app, "/api/gallery").await;
        assert_eq!(repos(&listed), ["acme/harbor"]);
        assert_eq!(listed["cities"][0]["thumbnail"], Value::Null);
    }
    let kept: Option<String> = sqlx::query_scalar("SELECT thumbnail FROM results")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(kept.as_deref(), Some(""));
}
