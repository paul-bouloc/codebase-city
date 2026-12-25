//! A user's history of analyses (`GET /api/me/analyses`) and how long it
//! keeps them, against a real Postgres.

// Test helpers are not `#[test]` functions, so clippy.toml does not cover them.
#![allow(clippy::unwrap_used)]

use std::net::SocketAddr;
use std::path::Path;
use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::extract::connect_info::MockConnectInfo;
use axum::http::{Request, StatusCode, header};
use http_body_util::BodyExt;
use serde_json::Value;
use server::auth::Auth;
use server::auth::cookies;
use server::auth::secret::RandomToken;
use server::github::{Descriptions, GithubClient};
use server::http::limits::Limits;
use server::http::{AppState, router};
use server::queue::{Queue, QueueConfig};
use server::rate_limit::ClientIp;
use server::store::history;
use server::store::users::{self, Identity};
use server::views::Views;
use sqlx::PgPool;
use tower::ServiceExt;

const DAY: i64 = 24 * 60 * 60;

fn app(pool: PgPool) -> Router {
    let auth = Arc::new(Auth::new("http://localhost:8080".into(), None));
    let web_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/web");
    // Never started: this route queues nothing.
    let queue = Queue::new(
        pool.clone(),
        GithubClient::new(None).unwrap(),
        QueueConfig::default(),
    );
    router(
        AppState {
            pool,
            auth,
            queue,
            descriptions: Descriptions::new(GithubClient::new(None).unwrap()),
            limits: Limits::new(ClientIp::Connection),
            views: Views::default(),
            database_volume: None,
        },
        &web_dir,
    )
    .layer(MockConnectInfo(SocketAddr::from(([127, 0, 0, 1], 40_000))))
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

/// The repository `acme/{name}`.
async fn repo(pool: &PgPool, name: &str) -> i64 {
    sqlx::query_scalar("INSERT INTO repos (owner, name) VALUES ('acme', $1) RETURNING id")
        .bind(name)
        .fetch_one(pool)
        .await
        .unwrap()
}

/// An analysis of `repo` launched by `user` `seconds_ago`, each of a commit
/// of its own.
async fn launched(
    pool: &PgPool,
    repo: i64,
    user: &User,
    state: &str,
    cost: i32,
    seconds_ago: i64,
) -> i64 {
    sqlx::query_scalar(
        "INSERT INTO analyses
             (repo_id, sha, committed_at, analyzer_version, state, error, stage, heartbeat_at,
              requested_by, cost, queued_at)
         VALUES ($1, md5(random()::text) || '00000000', now(), '1', $2,
                 CASE WHEN $2 = 'failed' THEN 'internal' END,
                 CASE WHEN $2 = 'building' THEN 'downloading' END,
                 CASE WHEN $2 = 'building' THEN now() END,
                 $3, $4, now() - $5::bigint * interval '1 second')
         RETURNING id",
    )
    .bind(repo)
    .bind(state)
    .bind(user.id)
    .bind(cost)
    .bind(seconds_ago)
    .fetch_one(pool)
    .await
    .unwrap()
}

struct Answer {
    status: StatusCode,
    cache_control: Option<String>,
    body: Value,
}

async fn list(app: &Router, user: Option<&User>, query: &str) -> Answer {
    let mut request = Request::get(format!("/api/me/analyses{query}"));
    if let Some(user) = user {
        request = request.header(header::COOKIE, &user.cookie);
    }
    let response = app
        .clone()
        .oneshot(request.body(Body::empty()).unwrap())
        .await
        .unwrap();
    let status = response.status();
    let cache_control = response
        .headers()
        .get(header::CACHE_CONTROL)
        .map(|value| value.to_str().unwrap().to_owned());
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    Answer {
        status,
        cache_control,
        body: serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    }
}

fn ids(answer: &Answer) -> Vec<i64> {
    answer.body["analyses"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| entry["id"].as_i64().unwrap())
        .collect()
}

fn after(answer: &Answer) -> String {
    format!("?before={}", answer.body["next"].as_i64().unwrap())
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn the_history_is_paged_newest_first(pool: PgPool) {
    let app = app(pool.clone());
    let lena = user(&pool, 1).await;
    let other = user(&pool, 2).await;
    let harbor = repo(&pool, "harbor").await;
    let mut launches = Vec::new();
    for i in 0..23 {
        launches.push(launched(&pool, harbor, &lena, "done", 1, 1000 - i).await);
    }
    launched(&pool, harbor, &other, "done", 1, 10).await;
    launches.reverse();

    let first = list(&app, Some(&lena), "").await;
    assert_eq!(first.status, StatusCode::OK);
    assert_eq!(first.cache_control.as_deref(), Some("no-store"));
    assert_eq!(first.body["total"], 23);
    assert_eq!(ids(&first), launches[..10]);

    // Launched between two pages: the next page neither repeats nor skips.
    let newest = launched(&pool, harbor, &lena, "queued", 1, 0).await;
    let second = list(&app, Some(&lena), &after(&first)).await;
    assert_eq!(second.body["total"], 24);
    assert_eq!(ids(&second), launches[10..20]);

    let last = list(&app, Some(&lena), &after(&second)).await;
    assert_eq!(ids(&last), launches[20..]);
    assert_eq!(last.body["next"], Value::Null);

    let again = list(&app, Some(&lena), "").await;
    assert_eq!(ids(&again)[0], newest);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn an_entry_says_what_and_how_much(pool: PgPool) {
    let app = app(pool.clone());
    let lena = user(&pool, 1).await;
    let harbor = repo(&pool, "Harbor").await;
    let done = launched(&pool, harbor, &lena, "done", 2, 60).await;
    launched(&pool, harbor, &lena, "failed", 0, 50).await;
    launched(&pool, harbor, &lena, "cancelled", 0, 40).await;
    launched(&pool, harbor, &lena, "queued", 1, 30).await;

    let answer = list(&app, Some(&lena), "").await;
    let entries = answer.body["analyses"].as_array().unwrap();
    let states: Vec<_> = entries
        .iter()
        .map(|entry| {
            (
                entry["state"].as_str().unwrap(),
                entry["cost"].as_i64().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        states,
        [("queued", 1), ("cancelled", 0), ("failed", 0), ("done", 2)]
    );
    let oldest = &entries[3];
    assert_eq!(oldest["id"], done);
    assert_eq!(oldest["repo"], "acme/Harbor");
    let queued_at = oldest["queuedAt"].as_str().unwrap();
    assert!(
        queued_at.ends_with('Z') && queued_at.len() == 20,
        "{queued_at}"
    );
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn the_month_counts_what_was_used_since_its_first_day_utc(pool: PgPool) {
    let app = app(pool.clone());
    let lena = user(&pool, 1).await;
    let other = user(&pool, 2).await;
    let harbor = repo(&pool, "harbor").await;
    launched(&pool, harbor, &lena, "done", 2, 0).await;
    launched(&pool, harbor, &other, "done", 7, 0).await;
    launched(&pool, harbor, &lena, "failed", 0, 0).await;
    launched(&pool, harbor, &lena, "building", 1, 0).await;
    // The last second of last month, UTC.
    let last_month = launched(&pool, harbor, &lena, "done", 5, 0).await;
    sqlx::query(
        "UPDATE analyses SET queued_at = date_trunc('month', now(), 'UTC') - interval '1 second'
         WHERE id = $1",
    )
    .bind(last_month)
    .execute(&pool)
    .await
    .unwrap();

    // An admin's retry costs her nothing.
    let retry = launched(&pool, harbor, &lena, "done", 4, 0).await;
    sqlx::query("UPDATE analyses SET charged = false WHERE id = $1")
        .bind(retry)
        .execute(&pool)
        .await
        .unwrap();

    let answer = list(&app, Some(&lena), "").await;
    assert_eq!(answer.body["usedThisMonth"], 3);
    assert_eq!(answer.body["total"], 5);
    let entry = answer.body["analyses"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["id"] == retry)
        .unwrap();
    assert_eq!(entry["cost"], 0);
    assert_eq!(entry["free"], true);
    let paid = answer.body["analyses"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["id"] != retry)
        .unwrap();
    assert_eq!(paid["free"], false);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn the_history_keeps_ninety_days(pool: PgPool) {
    let app = app(pool.clone());
    let lena = user(&pool, 1).await;
    let harbor = repo(&pool, "harbor").await;
    let recent = launched(&pool, harbor, &lena, "done", 1, 89 * DAY).await;
    let old = launched(&pool, harbor, &lena, "done", 1, 91 * DAY).await;
    let old_failed = launched(&pool, harbor, &lena, "failed", 0, 91 * DAY).await;
    // Under way, however old: still the one their launcher may cancel.
    let old_queued = launched(&pool, harbor, &lena, "queued", 1, 91 * DAY).await;

    // Listed by its age alone, before anything forgets it.
    let answer = list(&app, Some(&lena), "").await;
    assert_eq!(ids(&answer), [recent]);
    assert_eq!(answer.body["total"], 1);

    assert_eq!(history::forget_old(&pool).await.unwrap(), 2);
    let launchers: Vec<(i64, Option<i64>)> =
        sqlx::query_as("SELECT id, requested_by FROM analyses ORDER BY id")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(
        launchers,
        [
            (recent, Some(lena.id)),
            (old, None),
            (old_failed, None),
            (old_queued, Some(lena.id)),
        ]
    );
    assert_eq!(history::forget_old(&pool).await.unwrap(), 0);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn an_empty_history_is_an_empty_page(pool: PgPool) {
    let app = app(pool.clone());
    let lena = user(&pool, 1).await;
    let answer = list(&app, Some(&lena), "").await;
    assert_eq!(answer.status, StatusCode::OK);
    assert_eq!(
        answer.body,
        serde_json::json!({ "total": 0, "usedThisMonth": 0, "analyses": [], "next": null })
    );
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn the_history_needs_a_session_and_a_readable_page(pool: PgPool) {
    let app = app(pool.clone());
    let lena = user(&pool, 1).await;
    let signed_out = list(&app, None, "").await;
    assert_eq!(signed_out.status, StatusCode::UNAUTHORIZED);
    assert_eq!(signed_out.body["code"], "signed_out");
    for query in ["?before=abc", "?before=0", "?before=-4", "?before="] {
        let answer = list(&app, Some(&lena), query).await;
        assert_eq!(answer.status, StatusCode::BAD_REQUEST, "{query}");
        assert_eq!(answer.body["code"], "invalid_page", "{query}");
    }
    let unknown = list(&app, Some(&lena), "?before=999999").await;
    assert_eq!(unknown.status, StatusCode::OK);
}
