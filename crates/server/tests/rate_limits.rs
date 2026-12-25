//! Rate limits on the API, by client address, against a real Postgres
//! (`just db-up`) and a fake GitHub.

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
use axum::http::{HeaderName, Request, StatusCode, header};
use fake_github::FakeGithub;
use http_body_util::BodyExt;
use serde_json::Value;
use server::auth::Auth;
use server::github::Descriptions;
use server::http::limits::Limits;
use server::http::{AppState, router};
use server::queue::{Queue, QueueConfig};
use server::rate_limit::ClientIp;
use server::views::Views;
use sqlx::PgPool;
use tower::ServiceExt;

const ORIGIN: &str = "http://localhost:8080";

/// A GitHub that knows no repository: each description asks it again.
async fn github() -> FakeGithub {
    FakeGithub::start().await
}

fn site(pool: &PgPool, github: &FakeGithub, source: ClientIp) -> Router {
    let queue = Queue::new(pool.clone(), github.client(None), QueueConfig::default());
    let auth = Arc::new(Auth::new(ORIGIN.into(), None));
    let web_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/web");
    router(
        AppState {
            pool: pool.clone(),
            auth,
            queue,
            descriptions: Descriptions::new(github.client(None)),
            limits: Limits::new(source),
            views: Views::default(),
            database_volume: None,
        },
        &web_dir,
    )
    .layer(MockConnectInfo(SocketAddr::from(([10, 0, 0, 1], 40_000))))
}

fn real_ip() -> ClientIp {
    ClientIp::Header(HeaderName::from_static("x-real-ip"))
}

struct Answer {
    status: StatusCode,
    retry_after: Option<String>,
    cache_control: Option<String>,
    body: Value,
}

async fn get(app: &Router, uri: &str, real_ip: Option<&str>) -> Answer {
    let mut request = Request::get(uri);
    if let Some(ip) = real_ip {
        request = request.header("x-real-ip", ip);
    }
    let response = app
        .clone()
        .oneshot(request.body(Body::empty()).unwrap())
        .await
        .unwrap();
    let header = |name| {
        response
            .headers()
            .get(name)
            .map(|value: &header::HeaderValue| value.to_str().unwrap().to_owned())
    };
    let retry_after = header(header::RETRY_AFTER);
    let cache_control = header(header::CACHE_CONTROL);
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    Answer {
        status,
        retry_after,
        cache_control,
        body: serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    }
}

/// Describes a different repository each time, so the cache never helps.
async fn describe(app: &Router, n: usize, real_ip: Option<&str>) -> Answer {
    get(app, &format!("/api/repos/acme/repo-{n}"), real_ip).await
}

fn assert_rate_limited(answer: &Answer) {
    assert_eq!(
        answer.status,
        StatusCode::TOO_MANY_REQUESTS,
        "{}",
        answer.body
    );
    assert_eq!(answer.body["code"], "rate_limited");
    assert_eq!(answer.cache_control.as_deref(), Some("no-store"));
    let seconds: u64 = answer.retry_after.as_deref().unwrap().parse().unwrap();
    assert!((1..=6).contains(&seconds), "Retry-After: {seconds}");
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn descriptions_past_the_burst_are_refused_without_asking_github(pool: PgPool) {
    let github = github().await;
    let app = site(&pool, &github, ClientIp::Connection);

    for n in 0..10 {
        let answer = describe(&app, n, None).await;
        assert_eq!(answer.status, StatusCode::NOT_FOUND, "{}", answer.body);
    }
    let asked = github.total_requests();

    assert_rate_limited(&describe(&app, 10, None).await);
    assert_eq!(github.total_requests(), asked);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn another_address_is_counted_apart(pool: PgPool) {
    let github = github().await;
    let app = site(&pool, &github, real_ip());

    for n in 0..10 {
        describe(&app, n, Some("203.0.113.7")).await;
    }
    assert_rate_limited(&describe(&app, 10, Some("203.0.113.7")).await);
    assert_eq!(
        describe(&app, 11, Some("203.0.113.8")).await.status,
        StatusCode::NOT_FOUND
    );
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_forged_header_counts_for_nothing_unless_configured(pool: PgPool) {
    let github = github().await;
    let app = site(&pool, &github, ClientIp::Connection);

    for n in 0..10 {
        let forged = format!("203.0.113.{n}");
        describe(&app, n, Some(&forged)).await;
    }
    assert_rate_limited(&describe(&app, 10, Some("198.51.100.1")).await);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_missing_header_counts_against_the_connection(pool: PgPool) {
    let github = github().await;
    let app = site(&pool, &github, real_ip());

    for n in 0..10 {
        describe(&app, n, None).await;
    }
    assert_rate_limited(&describe(&app, 10, None).await);
    assert_eq!(
        describe(&app, 11, Some("203.0.113.7")).await.status,
        StatusCode::NOT_FOUND
    );
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn cities_count_against_the_api_bucket_only(pool: PgPool) {
    let github = github().await;
    let app = site(&pool, &github, ClientIp::Connection);

    // Past the GitHub burst: cities still open.
    for n in 0..11 {
        describe(&app, n, None).await;
    }
    let city = get(&app, "/api/cities/acme/harbor", None).await;
    assert_eq!(city.status, StatusCode::NOT_FOUND);
    assert_eq!(city.body["code"], "not_found");

    // The API bucket holds 60 at once; 11 descriptions and a city are spent,
    // so 48 more cities open. It gets one back every 500 ms of real time: a
    // slow machine may see a few more.
    let mut opened = 0;
    let refusal = loop {
        let answer = get(&app, "/api/cities/acme/harbor", None).await;
        if answer.status != StatusCode::NOT_FOUND {
            break answer;
        }
        opened += 1;
        assert!(opened <= 60, "the API bucket never refused");
    };
    assert!((48..=52).contains(&opened), "{opened} cities opened");
    assert_eq!(refusal.status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(refusal.body["code"], "rate_limited");
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn health_is_never_limited(pool: PgPool) {
    let github = github().await;
    let app = site(&pool, &github, ClientIp::Connection);

    for _ in 0..100 {
        assert_eq!(get(&app, "/api/health", None).await.status, StatusCode::OK);
    }
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn the_web_app_is_never_limited(pool: PgPool) {
    let github = github().await;
    let app = site(&pool, &github, ClientIp::Connection);

    for _ in 0..100 {
        assert_eq!(get(&app, "/", None).await.status, StatusCode::OK);
    }
}
