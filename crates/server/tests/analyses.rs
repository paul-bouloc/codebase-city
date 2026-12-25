//! Launching, following and cancelling analyses over HTTP, with quotas,
//! against a real Postgres (`just db-up`) and a fake GitHub.

// Test helpers are not `#[test]` functions, so clippy.toml does not cover them.
#![allow(clippy::unwrap_used)]

#[path = "support/fake_github.rs"]
mod fake_github;

use std::net::SocketAddr;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::extract::connect_info::MockConnectInfo;
use axum::http::{Request, StatusCode, header};
use fake_github::{FakeGithub, Reply, SHA, tarball};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use server::auth::Auth;
use server::auth::cookies;
use server::auth::secret::RandomToken;
use server::github::{Descriptions, RepoName};
use server::http::limits::Limits;
use server::http::{AppState, router};
use server::ingest::Limits as IngestLimits;
use server::queue::{Analyze, Guards, Queue, QueueConfig, Submitted};
use server::quota::{Launcher, Refusal};
use server::rate_limit::ClientIp;
use server::store::users::{self, Identity};
use server::views::Views;
use sqlx::PgPool;
use tower::ServiceExt;

const ORIGIN: &str = "http://localhost:8080";
const COMMITTED_AT: &str = "2026-11-20T09:15:00Z";
const MB: usize = 1024 * 1024;

/// A GitHub that knows `acme/{name}` for each name, all at the same commit,
/// with `files` in their archive.
async fn github_with(names: &[&str], files: &[(&str, Vec<u8>)]) -> FakeGithub {
    let github = FakeGithub::start().await;
    let files: Vec<(&str, &[u8])> = files
        .iter()
        .map(|(path, content)| (*path, content.as_slice()))
        .collect();
    let archive = tarball(&files);
    for name in names {
        github.on(
            &format!("/repos/acme/{name}"),
            [Reply::Json(
                200,
                format!(r#"{{"full_name":"acme/{name}","private":false,"default_branch":"main"}}"#),
            )],
        );
        github.on(
            &format!("/repos/acme/{name}/commits"),
            [Reply::Json(
                200,
                format!(
                    r#"[{{"sha":"{SHA}","commit":{{"committer":{{"date":"{COMMITTED_AT}"}}}}}}]"#
                ),
            )],
        );
        github.on(
            &format!("/acme/{name}/tar.gz/{SHA}"),
            [Reply::Archive(archive.clone())],
        );
    }
    github
}

async fn github(names: &[&str]) -> FakeGithub {
    github_with(
        names,
        &[("src/index.ts", b"export const harbor = 1;\n".to_vec())],
    )
    .await
}

/// Over 50 MB of code kept: the repository costs 2.
fn large_files() -> Vec<(String, Vec<u8>)> {
    let line = b"export const harbor = 1;\n";
    let content: Vec<u8> = line.iter().copied().cycle().take(MB - 100).collect();
    (0..51)
        .map(|i| (format!("src/part{i}.ts"), content.clone()))
        .collect()
}

/// The analysis without its work: the result of an empty repository, at once.
fn quick_analysis() -> Analyze {
    Arc::new(|repo, sha, _files, ignored, _| analyzer::analyze(repo, sha, Vec::new(), ignored))
}

fn config(workers: usize) -> QueueConfig {
    QueueConfig {
        workers,
        heartbeat_every: Duration::from_millis(50),
        stale_after: Duration::from_millis(300),
        poll_every: Duration::from_millis(20),
        ..QueueConfig::default()
    }
}

struct Site {
    app: Router,
    queue: Queue,
}

fn site(pool: &PgPool, github: &FakeGithub, config: QueueConfig) -> Site {
    site_with(pool, github, config, quick_analysis())
}

fn site_with(pool: &PgPool, github: &FakeGithub, config: QueueConfig, analyze: Analyze) -> Site {
    let queue = Queue::with_analyze(pool.clone(), github.client(None), config, analyze);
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

/// A signed-in user: their id and session cookie.
struct User {
    id: i64,
    cookie: String,
}

async fn user(pool: &PgPool, github_id: i64) -> User {
    let token = RandomToken::generate().unwrap();
    let identity = Identity {
        github_id,
        login: format!("user{github_id}"),
        avatar_url: None,
    };
    let id = users::sign_in(pool, &identity, &token.hash())
        .await
        .unwrap();
    User {
        id,
        cookie: format!("{}={}", cookies::SESSION, token.as_str()),
    }
}

struct Answer {
    status: StatusCode,
    cache_control: Option<String>,
    body: Value,
}

async fn send(app: &Router, request: Request<Body>) -> Answer {
    let response = app.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let cache_control = response
        .headers()
        .get(header::CACHE_CONTROL)
        .map(|value| value.to_str().unwrap().to_owned());
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let body = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    Answer {
        status,
        cache_control,
        body,
    }
}

async fn post(app: &Router, uri: &str, user: Option<&User>, body: &str) -> Answer {
    let mut request = Request::post(uri)
        .header(header::ORIGIN, ORIGIN)
        .header(header::CONTENT_TYPE, "application/json");
    if let Some(user) = user {
        request = request.header(header::COOKIE, &user.cookie);
    }
    send(app, request.body(Body::from(body.to_owned())).unwrap()).await
}

async fn launch(site: &Site, user: Option<&User>, repo: &str) -> Answer {
    let body = json!({ "repo": repo }).to_string();
    post(&site.app, "/api/analyses", user, &body).await
}

async fn get(app: &Router, uri: &str, user: Option<&User>) -> Answer {
    let mut request = Request::get(uri);
    if let Some(user) = user {
        request = request.header(header::COOKIE, &user.cookie);
    }
    send(app, request.body(Body::empty()).unwrap()).await
}

fn assert_refused(answer: &Answer, status: StatusCode, code: &str) {
    assert_eq!(
        (answer.status, answer.body["code"].as_str()),
        (status, Some(code)),
        "{}",
        answer.body
    );
}

/// Launches and expects the analysis queued: its id.
async fn queued(site: &Site, user: &User, repo: &str) -> i64 {
    let answer = launch(site, Some(user), repo).await;
    assert_eq!(answer.status, StatusCode::ACCEPTED, "{}", answer.body);
    answer.body["analysisId"].as_i64().unwrap()
}

/// Waits until the analysis is in `state`, for 10 s at most. It looks every
/// 100 ms: faster, it would empty the API's rate limit bucket of 60 requests
/// within a run, and the test's next request would be refused.
async fn wait_for(site: &Site, id: i64, state: &str) -> Value {
    let uri = format!("/api/analyses/{id}");
    for _ in 0..100 {
        let answer = get(&site.app, &uri, None).await;
        if answer.body["state"] == state {
            return answer.body;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("never {state}: {}", get(&site.app, &uri, None).await.body);
}

async fn cost(pool: &PgPool, id: i64) -> i32 {
    sqlx::query_scalar("SELECT cost FROM analyses WHERE id = $1")
        .bind(id)
        .fetch_one(pool)
        .await
        .unwrap()
}

/// What a user spent today.
async fn spent(pool: &PgPool, user: &User) -> i64 {
    sqlx::query_scalar("SELECT COALESCE(sum(cost), 0) FROM analyses WHERE requested_by = $1")
        .bind(user.id)
        .fetch_one(pool)
        .await
        .unwrap()
}

async fn analyses(pool: &PgPool) -> i64 {
    sqlx::query_scalar("SELECT count(*) FROM analyses")
        .fetch_one(pool)
        .await
        .unwrap()
}

async fn set_quota(pool: &PgPool, user: &User, quota: i32) {
    sqlx::query("UPDATE users SET daily_quota = $2 WHERE id = $1")
        .bind(user.id)
        .bind(quota)
        .execute(pool)
        .await
        .unwrap();
}

async fn block(pool: &PgPool, user: &User) {
    sqlx::query("UPDATE users SET blocked_at = now() WHERE id = $1")
        .bind(user.id)
        .execute(pool)
        .await
        .unwrap();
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

/// The next midnight UTC, as the database sees it.
async fn next_midnight(pool: &PgPool) -> String {
    sqlx::query_scalar(
        r#"SELECT to_char((date_trunc('day', now(), 'UTC') + interval '1 day') AT TIME ZONE 'UTC',
                          'YYYY-MM-DD"T"HH24:MI:SS"Z"')"#,
    )
    .fetch_one(pool)
    .await
    .unwrap()
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_launch_queues_an_analysis_and_reserves_one_unit(pool: PgPool) {
    let github = github(&["harbor"]).await;
    // GitHub reads names whatever their case, and writes its own.
    github.on(
        "/repos/ACME/harbor",
        [Reply::Json(
            200,
            r#"{"full_name":"acme/harbor","private":false,"default_branch":"main"}"#.into(),
        )],
    );
    let site = site(&pool, &github, config(0));
    let user = user(&pool, 1).await;

    let answer = launch(&site, Some(&user), "ACME/harbor").await;
    assert_eq!(answer.status, StatusCode::ACCEPTED, "{}", answer.body);
    assert_eq!(answer.body["state"], "queued");
    assert_eq!(answer.body["position"], 1);
    assert_eq!(answer.cache_control.as_deref(), Some("no-store"));
    let id = answer.body["analysisId"].as_i64().unwrap();
    assert_eq!(cost(&pool, id).await, 1);

    let followed = get(&site.app, &format!("/api/analyses/{id}"), Some(&user)).await;
    assert_eq!(followed.body["repo"], "acme/harbor");
    assert_eq!(followed.body["sha"], SHA);
    assert_eq!(followed.body["stage"], Value::Null);
    assert_eq!(followed.body["position"], 1);
    assert_eq!(followed.body["cost"], 1);
    assert_eq!(followed.body["refunded"], false);
    assert!(followed.body["queuedAt"].as_str().unwrap().ends_with('Z'));
    assert_eq!(followed.body["startedAt"], Value::Null);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn checks_come_in_their_order(pool: PgPool) {
    let github = github(&["harbor"]).await;
    let site = site(&pool, &github, config(0));
    let user = user(&pool, 1).await;

    setting(&pool, "maintenance", r#"{"until":"2026-11-25T15:00:00Z"}"#).await;
    let paused = launch(&site, None, "acme/harbor").await;
    assert_refused(&paused, StatusCode::SERVICE_UNAVAILABLE, "maintenance");
    assert_eq!(paused.body["until"], "2026-11-25T15:00:00Z");
    setting(&pool, "maintenance", r#"{"until":null}"#).await;
    let paused = launch(&site, Some(&user), "nobody").await;
    assert_refused(&paused, StatusCode::SERVICE_UNAVAILABLE, "maintenance");
    assert_eq!(paused.body["until"], Value::Null);
    // Switched off without removing the setting.
    setting(&pool, "maintenance", "false").await;

    let signed_out = launch(&site, None, "nobody").await;
    assert_refused(&signed_out, StatusCode::UNAUTHORIZED, "signed_out");

    // Blocked and out of quota: blocked comes first.
    block(&pool, &user).await;
    set_quota(&pool, &user, 0).await;
    let blocked = launch(&site, Some(&user), "nobody").await;
    assert_refused(&blocked, StatusCode::FORBIDDEN, "blocked");

    let other = self::user(&pool, 2).await;
    let invalid = launch(&site, Some(&other), "nobody").await;
    assert_refused(&invalid, StatusCode::BAD_REQUEST, "invalid_repo");
    let garbled = post(&site.app, "/api/analyses", Some(&other), "{").await;
    assert_refused(&garbled, StatusCode::BAD_REQUEST, "invalid_repo");
    assert_eq!(analyses(&pool).await, 0);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_block_after_the_first_checks_still_refuses(pool: PgPool) {
    let github = github(&["harbor"]).await;
    let site = site(&pool, &github, config(0));
    let user = user(&pool, 1).await;
    // Blocked once the route has looked, before the queue admits it.
    block(&pool, &user).await;
    let repo = RepoName::parse("acme/harbor").unwrap();
    let (_, submitted) = site
        .queue
        .submit_as(&repo, &Launcher { user_id: user.id })
        .await
        .unwrap();
    assert_eq!(submitted, Submitted::Refused(Refusal::Blocked));
    assert_eq!(analyses(&pool).await, 0);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_private_repository_answers_as_a_missing_one(pool: PgPool) {
    let github = github(&[]).await;
    github.on(
        "/repos/acme/secret",
        [Reply::Json(
            200,
            r#"{"full_name":"acme/secret","private":true,"default_branch":"main"}"#.into(),
        )],
    );
    github.on(
        "/repos/acme/empty",
        [Reply::Json(
            200,
            r#"{"full_name":"acme/empty","private":false,"default_branch":"main"}"#.into(),
        )],
    );
    github.on("/repos/acme/empty/commits", [Reply::Json(409, "{}".into())]);
    github.on("/repos/acme/down", [Reply::text(502, "Bad Gateway")]);
    let site = site(&pool, &github, config(0));
    let user = user(&pool, 1).await;

    let private = launch(&site, Some(&user), "acme/secret").await;
    let missing = launch(&site, Some(&user), "acme/nowhere").await;
    assert_refused(&private, StatusCode::NOT_FOUND, "not_found");
    assert_eq!(private.body, missing.body);

    let empty = launch(&site, Some(&user), "acme/empty").await;
    assert_refused(&empty, StatusCode::UNPROCESSABLE_ENTITY, "empty");
    let down = launch(&site, Some(&user), "acme/down").await;
    assert_refused(&down, StatusCode::SERVICE_UNAVAILABLE, "github_unavailable");
    assert_eq!(analyses(&pool).await, 0);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_launch_needs_this_site_as_origin(pool: PgPool) {
    let github = github(&["harbor"]).await;
    let site = site(&pool, &github, config(0));
    let user = user(&pool, 1).await;
    let request = Request::post("/api/analyses")
        .header(header::COOKIE, &user.cookie)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(r#"{"repo":"acme/harbor"}"#))
        .unwrap();
    let answer = send(&site.app, request).await;
    assert_refused(&answer, StatusCode::FORBIDDEN, "bad_origin");
    assert_eq!(analyses(&pool).await, 0);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_city_already_built_opens_for_free(pool: PgPool) {
    let github = github(&["harbor"]).await;
    let site = site(&pool, &github, config(1));
    let running = site.queue.start();
    let builder = user(&pool, 1).await;
    let id = queued(&site, &builder, "acme/harbor").await;
    wait_for(&site, id, "done").await;

    // Even without any quota left.
    let visitor = user(&pool, 2).await;
    set_quota(&pool, &visitor, 0).await;
    let answer = launch(&site, Some(&visitor), "acme/harbor").await;
    assert_eq!(answer.status, StatusCode::OK, "{}", answer.body);
    assert_eq!(
        answer.body,
        json!({ "state": "ready", "repo": "acme/harbor", "sha": SHA })
    );
    assert_eq!(spent(&pool, &visitor).await, 0);
    running.stop().await;
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_commit_being_built_is_joined_for_free(pool: PgPool) {
    let github = github(&["harbor"]).await;
    let site = site(&pool, &github, config(0));
    let builder = user(&pool, 1).await;
    let id = queued(&site, &builder, "acme/harbor").await;

    let joiner = user(&pool, 2).await;
    set_quota(&pool, &joiner, 0).await;
    let answer = launch(&site, Some(&joiner), "acme/harbor").await;
    assert_refused(&answer, StatusCode::CONFLICT, "being_built");
    assert_eq!(answer.body["analysisId"], id);
    assert!(answer.body["startedAt"].as_str().unwrap().ends_with('Z'));
    assert_eq!(spent(&pool, &joiner).await, 0);
    assert_eq!(analyses(&pool).await, 1);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn one_analysis_at_a_time_per_account(pool: PgPool) {
    let github = github(&["harbor", "dock"]).await;
    let site = site(&pool, &github, config(0));
    let user = user(&pool, 1).await;
    let id = queued(&site, &user, "acme/harbor").await;

    let answer = launch(&site, Some(&user), "acme/dock").await;
    assert_refused(&answer, StatusCode::CONFLICT, "already_building");
    assert_eq!(answer.body["analysisId"], id);
    assert_eq!(answer.body["repo"], "acme/harbor");
    assert_eq!(answer.body["stage"], Value::Null);
    assert_eq!(spent(&pool, &user).await, 1);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn two_clicks_at_once_launch_one_analysis(pool: PgPool) {
    let github = github(&["harbor", "dock"]).await;
    let site = Arc::new(site(&pool, &github, config(0)));
    let user = Arc::new(user(&pool, 1).await);

    let clicks: Vec<_> = ["acme/harbor", "acme/dock", "acme/harbor", "acme/dock"]
        .into_iter()
        .map(|repo| {
            let (site, user) = (Arc::clone(&site), Arc::clone(&user));
            tokio::spawn(async move { launch(&site, Some(&user), repo).await.status })
        })
        .collect();
    let mut statuses = Vec::new();
    for click in clicks {
        statuses.push(click.await.unwrap());
    }
    let accepted = statuses
        .iter()
        .filter(|status| **status == StatusCode::ACCEPTED)
        .count();
    assert_eq!(accepted, 1, "{statuses:?}");
    assert!(
        statuses
            .iter()
            .all(|status| [StatusCode::ACCEPTED, StatusCode::CONFLICT].contains(status))
    );
    assert_eq!(analyses(&pool).await, 1);
    assert_eq!(spent(&pool, &user).await, 1);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn the_site_stops_at_its_daily_cap(pool: PgPool) {
    let github = github(&["harbor", "dock"]).await;
    let site = site(&pool, &github, config(0));
    setting(&pool, "quota_site_day", "1").await;
    let first = user(&pool, 1).await;
    queued(&site, &first, "acme/harbor").await;

    let second = user(&pool, 2).await;
    let answer = launch(&site, Some(&second), "acme/dock").await;
    assert_refused(&answer, StatusCode::TOO_MANY_REQUESTS, "site_limit_reached");
    assert_eq!(spent(&pool, &second).await, 0);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_user_stops_at_their_own_quota(pool: PgPool) {
    let github = github(&["harbor", "dock"]).await;
    let site = site(&pool, &github, config(1));
    let running = site.queue.start();
    let user = user(&pool, 1).await;
    set_quota(&pool, &user, 1).await;
    let id = queued(&site, &user, "acme/harbor").await;
    wait_for(&site, id, "done").await;

    let answer = launch(&site, Some(&user), "acme/dock").await;
    assert_refused(&answer, StatusCode::TOO_MANY_REQUESTS, "quota_exhausted");
    assert_eq!(answer.body["resetsAt"], next_midnight(&pool).await);
    assert_eq!(analyses(&pool).await, 1);
    running.stop().await;
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_city_built_costs_what_its_size_says(pool: PgPool) {
    let large = large_files();
    let large: Vec<(&str, Vec<u8>)> = large
        .iter()
        .map(|(path, content)| (path.as_str(), content.clone()))
        .collect();
    let github = github_with(&["harbor", "dock"], &large).await;
    let small = self::github(&["skiff"]).await;
    let site_large = site(&pool, &github, config(1));
    let running = site_large.queue.start();

    let user = user(&pool, 1).await;
    let id = queued(&site_large, &user, "acme/harbor").await;
    let done = wait_for(&site_large, id, "done").await;
    assert_eq!(done.get("cost"), None, "only its launcher sees its cost");
    assert_eq!(cost(&pool, id).await, 2);
    let followed = get(&site_large.app, &format!("/api/analyses/{id}"), Some(&user)).await;
    assert_eq!(followed.body["cost"], 2);
    assert_eq!(followed.body["refunded"], false);

    // One unit left of 3: the next one costs 1, and the quota falls to 0.
    set_quota(&pool, &user, 3).await;
    let id = queued(&site_large, &user, "acme/dock").await;
    wait_for(&site_large, id, "done").await;
    assert_eq!(cost(&pool, id).await, 1);
    let me = get(&site_large.app, "/api/me", Some(&user)).await;
    assert_eq!(me.body["quota"]["left"], 0);
    running.stop().await;

    let site_small = site(&pool, &small, config(1));
    let running = site_small.queue.start();
    let other = self::user(&pool, 2).await;
    let id = queued(&site_small, &other, "acme/skiff").await;
    wait_for(&site_small, id, "done").await;
    assert_eq!(cost(&pool, id).await, 1);
    running.stop().await;
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn its_launcher_sees_the_cost_once_the_repository_is_downloaded(pool: PgPool) {
    let large = large_files();
    let large: Vec<(&str, Vec<u8>)> = large
        .iter()
        .map(|(path, content)| (path.as_str(), content.clone()))
        .collect();
    let github = github_with(&["harbor"], &large).await;
    // Long enough to look while the city is computed.
    let slow: Analyze = Arc::new(|repo, sha, _files, ignored, _| {
        std::thread::sleep(Duration::from_millis(800));
        analyzer::analyze(repo, sha, Vec::new(), ignored)
    });
    let site = site_with(&pool, &github, config(1), slow);
    let running = site.queue.start();
    let user = user(&pool, 1).await;
    let id = queued(&site, &user, "acme/harbor").await;

    // Every 100 ms, like `wait_for`, to stay within the rate limit.
    let mut seen = None;
    for _ in 0..50 {
        let followed = get(&site.app, &format!("/api/analyses/{id}"), Some(&user)).await;
        if followed.body["state"] == "building" && followed.body["cost"] == 2 {
            seen = Some(followed.body);
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    let seen = seen.expect("the cost of 2 never showed while building");
    assert_eq!(seen["stage"], "analyzing");
    // The quota counts it already.
    let me = get(&site.app, "/api/me", Some(&user)).await;
    assert_eq!(me.body["quota"]["left"], 8);

    wait_for(&site, id, "done").await;
    assert_eq!(cost(&pool, id).await, 2);
    running.stop().await;
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_failed_analysis_is_refunded(pool: PgPool) {
    let github = github(&["harbor", "dock"]).await;
    github.on(
        &format!("/acme/dock/tar.gz/{SHA}"),
        [Reply::text(502, "Bad Gateway")],
    );
    let mut config = config(1);
    config.guards = Guards::Fixed {
        limits: IngestLimits {
            archive_bytes: 10,
            ..IngestLimits::default()
        },
        analysis_timeout: Duration::from_secs(180),
    };
    let site = site(&pool, &github, config);
    let running = site.queue.start();
    let user = user(&pool, 1).await;

    // A guard: the archive is too large.
    let id = queued(&site, &user, "acme/harbor").await;
    let failed = wait_for(&site, id, "failed").await;
    assert_eq!(failed["failure"], "archive_too_large");
    assert_eq!(failed["limit"], 10);
    assert_eq!(cost(&pool, id).await, 0);
    let followed = get(&site.app, &format!("/api/analyses/{id}"), Some(&user)).await;
    assert_eq!(followed.body["refunded"], true);
    assert_eq!(followed.body["cost"], 0);

    // GitHub fails while sending the archive.
    let id = queued(&site, &user, "acme/dock").await;
    let failed = wait_for(&site, id, "failed").await;
    assert_eq!(failed["failure"], "github_unavailable");
    assert_eq!(failed["limit"], Value::Null);
    assert_eq!(cost(&pool, id).await, 0);
    assert_eq!(spent(&pool, &user).await, 0);
    running.stop().await;
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn an_interrupted_analysis_is_refunded(pool: PgPool) {
    let github = github(&["harbor"]).await;
    // No worker: only the watch over silent analyses runs.
    let site = site(&pool, &github, config(0));
    let user = user(&pool, 1).await;
    let id = queued(&site, &user, "acme/harbor").await;
    let running = site.queue.start();

    // A run whose instance died, on its last attempt.
    sqlx::query(
        "UPDATE analyses SET state = 'building', stage = 'downloading', attempts = 2,
         heartbeat_at = now() - interval '1 hour' WHERE id = $1",
    )
    .bind(id)
    .execute(&pool)
    .await
    .unwrap();
    let failed = wait_for(&site, id, "failed").await;
    assert_eq!(failed["failure"], "interrupted");
    assert_eq!(cost(&pool, id).await, 0);
    running.stop().await;
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn only_its_launcher_cancels_a_queued_analysis(pool: PgPool) {
    let github = github(&["harbor"]).await;
    let site = site(&pool, &github, config(0));
    let launcher = user(&pool, 1).await;
    let other = user(&pool, 2).await;
    let id = queued(&site, &launcher, "acme/harbor").await;
    let cancel = format!("/api/analyses/{id}/cancel");

    let followed = get(&site.app, &format!("/api/analyses/{id}"), Some(&other)).await;
    assert_eq!(followed.body.get("cost"), None);
    assert_eq!(followed.body.get("refunded"), None);

    let anonymous = post(&site.app, &cancel, None, "").await;
    assert_refused(&anonymous, StatusCode::UNAUTHORIZED, "signed_out");
    let foreign = post(&site.app, &cancel, Some(&other), "").await;
    assert_refused(&foreign, StatusCode::NOT_FOUND, "not_found");
    let missing = post(
        &site.app,
        "/api/analyses/999999/cancel",
        Some(&launcher),
        "",
    )
    .await;
    assert_eq!(missing.body, foreign.body);

    let cancelled = post(&site.app, &cancel, Some(&launcher), "").await;
    assert_eq!(cancelled.status, StatusCode::OK, "{}", cancelled.body);
    assert_eq!(cancelled.body["state"], "cancelled");
    assert_eq!(cancelled.body["quota"]["left"], 10);
    assert_eq!(cancelled.body["quota"]["limit"], 10);
    assert_eq!(cost(&pool, id).await, 0);
    let followed = get(&site.app, &format!("/api/analyses/{id}"), Some(&launcher)).await;
    assert_eq!(followed.body["state"], "cancelled");
    assert_eq!(followed.body["refunded"], true);
    assert_eq!(followed.body["cancelledBy"], "launcher");

    let again = post(&site.app, &cancel, Some(&launcher), "").await;
    assert_refused(&again, StatusCode::CONFLICT, "not_cancellable");
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn an_analysis_others_joined_cannot_be_cancelled(pool: PgPool) {
    let github = github(&["harbor", "dock"]).await;
    let site = site(&pool, &github, config(0));
    let launcher = user(&pool, 1).await;

    // Asking again for one's own analysis does not count as joining it.
    let harbor = queued(&site, &launcher, "acme/harbor").await;
    let again = launch(&site, Some(&launcher), "acme/harbor").await;
    assert_refused(&again, StatusCode::CONFLICT, "being_built");
    assert_eq!(again.body["analysisId"], harbor);
    let cancelled = post(
        &site.app,
        &format!("/api/analyses/{harbor}/cancel"),
        Some(&launcher),
        "",
    )
    .await;
    assert_eq!(cancelled.status, StatusCode::OK, "{}", cancelled.body);

    let dock = queued(&site, &launcher, "acme/dock").await;
    let joiner = user(&pool, 2).await;
    let joined = launch(&site, Some(&joiner), "acme/dock").await;
    assert_refused(&joined, StatusCode::CONFLICT, "being_built");
    let refused = post(
        &site.app,
        &format!("/api/analyses/{dock}/cancel"),
        Some(&launcher),
        "",
    )
    .await;
    assert_refused(&refused, StatusCode::CONFLICT, "not_cancellable");
    assert_eq!(cost(&pool, dock).await, 1);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_started_analysis_cannot_be_cancelled(pool: PgPool) {
    let github = github(&["harbor"]).await;
    let site = site(&pool, &github, config(0));
    let launcher = user(&pool, 1).await;
    let id = queued(&site, &launcher, "acme/harbor").await;
    sqlx::query(
        "UPDATE analyses SET state = 'building', stage = 'downloading', attempts = 1,
         heartbeat_at = now() WHERE id = $1",
    )
    .bind(id)
    .execute(&pool)
    .await
    .unwrap();

    let answer = post(
        &site.app,
        &format!("/api/analyses/{id}/cancel"),
        Some(&launcher),
        "",
    )
    .await;
    assert_refused(&answer, StatusCode::CONFLICT, "not_cancellable");
    assert_eq!(cost(&pool, id).await, 1);
    let followed = get(&site.app, &format!("/api/analyses/{id}"), None).await;
    assert_eq!(followed.body["stage"], "downloading");
    assert_eq!(followed.body["position"], Value::Null);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn an_unknown_analysis_is_not_found(pool: PgPool) {
    let github = github(&[]).await;
    let site = site(&pool, &github, config(0));
    for uri in ["/api/analyses/999999", "/api/analyses/harbor"] {
        let answer = get(&site.app, uri, None).await;
        assert_refused(&answer, StatusCode::NOT_FOUND, "not_found");
    }
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn me_tells_the_quota_left(pool: PgPool) {
    let github = github(&["harbor"]).await;
    let site = site(&pool, &github, config(0));
    let user = user(&pool, 1).await;
    queued(&site, &user, "acme/harbor").await;

    let me = get(&site.app, "/api/me", Some(&user)).await;
    assert_eq!(me.status, StatusCode::OK);
    assert_eq!(me.body["blocked"], false);
    assert_eq!(
        me.body["quota"],
        json!({ "left": 9, "limit": 10, "resetsAt": next_midnight(&pool).await })
    );

    setting(&pool, "quota_per_user_day", "4").await;
    let me = get(&site.app, "/api/me", Some(&user)).await;
    assert_eq!(me.body["quota"]["limit"], 4);
    set_quota(&pool, &user, 0).await;
    block(&pool, &user).await;
    let me = get(&site.app, "/api/me", Some(&user)).await;
    assert_eq!(me.body["blocked"], true);
    assert_eq!(me.body["quota"]["left"], 0);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn the_site_cap_counts_units_not_analyses(pool: PgPool) {
    let github = github(&["harbor", "dock", "skiff", "quay"]).await;
    let site = site(&pool, &github, config(0));
    setting(&pool, "quota_site_day", "3").await;

    // A tool's analysis has no launcher and costs nothing.
    let repo = RepoName::parse("acme/harbor").unwrap();
    let (_, tool) = site.queue.submit(&repo).await.unwrap();
    let Submitted::Queued(tool) = tool else {
        panic!("{tool:?}");
    };
    let row: (Option<i64>, i32) =
        sqlx::query_as("SELECT requested_by, cost FROM analyses WHERE id = $1")
            .bind(tool.0)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(row, (None, 0));

    // A city that cost 2 counts 2.
    let first = user(&pool, 1).await;
    let id = queued(&site, &first, "acme/dock").await;
    sqlx::query("UPDATE analyses SET state = 'done', cost = 2, finished_at = now() WHERE id = $1")
        .bind(id)
        .execute(&pool)
        .await
        .unwrap();
    let second = user(&pool, 2).await;
    queued(&site, &second, "acme/skiff").await;

    let third = user(&pool, 3).await;
    let answer = launch(&site, Some(&third), "acme/quay").await;
    assert_refused(&answer, StatusCode::TOO_MANY_REQUESTS, "site_limit_reached");
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn yesterday_s_analyses_do_not_count(pool: PgPool) {
    let github = github(&["harbor", "dock"]).await;
    let site = site(&pool, &github, config(0));
    let user = user(&pool, 1).await;
    set_quota(&pool, &user, 1).await;
    setting(&pool, "quota_site_day", "1").await;
    let id = queued(&site, &user, "acme/harbor").await;
    sqlx::query(
        "UPDATE analyses SET state = 'done', finished_at = now(),
         queued_at = date_trunc('day', now(), 'UTC') - interval '1 second' WHERE id = $1",
    )
    .bind(id)
    .execute(&pool)
    .await
    .unwrap();

    queued(&site, &user, "acme/dock").await;
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn an_analysis_queued_again_keeps_its_reservation(pool: PgPool) {
    let github = github(&["harbor"]).await;
    // No worker: only the watch over silent analyses runs.
    let site = site(&pool, &github, config(0));
    let user = user(&pool, 1).await;
    let id = queued(&site, &user, "acme/harbor").await;
    let running = site.queue.start();
    sqlx::query(
        "UPDATE analyses SET state = 'building', stage = 'downloading', attempts = 1,
         heartbeat_at = now() - interval '1 hour' WHERE id = $1",
    )
    .bind(id)
    .execute(&pool)
    .await
    .unwrap();
    wait_for(&site, id, "queued").await;
    assert_eq!(cost(&pool, id).await, 1);
    running.stop().await;
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_user_removed_during_a_launch_is_signed_out(pool: PgPool) {
    let github = github(&["harbor"]).await;
    let site = site(&pool, &github, config(0));
    let user = user(&pool, 1).await;
    // Removed once the route has looked, before the queue admits it.
    sqlx::query("DELETE FROM users WHERE id = $1")
        .bind(user.id)
        .execute(&pool)
        .await
        .unwrap();
    let repo = RepoName::parse("acme/harbor").unwrap();
    let (_, submitted) = site
        .queue
        .submit_as(&repo, &Launcher { user_id: user.id })
        .await
        .unwrap();
    assert_eq!(submitted, Submitted::Refused(Refusal::SignedOut));
    assert_eq!(analyses(&pool).await, 0);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn an_admin_s_retry_under_way_leaves_its_launcher_free_to_launch(pool: PgPool) {
    let github = github(&["harbor"]).await;
    let site = site(&pool, &github, config(0));
    let user = user(&pool, 1).await;
    // A free retry of another repository, still in line, in their name.
    sqlx::query(
        "WITH repo AS (INSERT INTO repos (owner, name) VALUES ('acme', 'dock') RETURNING id)
         INSERT INTO analyses (repo_id, sha, committed_at, analyzer_version, requested_by, cost, charged)
         SELECT id, repeat('d', 40), now(), '1', $1, 1, false FROM repo",
    )
    .bind(user.id)
    .execute(&pool)
    .await
    .unwrap();
    let repo = RepoName::parse("acme/harbor").unwrap();
    let (_, submitted) = site
        .queue
        .submit_as(&repo, &Launcher { user_id: user.id })
        .await
        .unwrap();
    assert!(matches!(submitted, Submitted::Queued(_)), "{submitted:?}");
}
