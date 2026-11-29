//! The admin's API (`/api/admin`) and the audit log, against a real
//! Postgres.

// Test helpers are not `#[test]` functions, so clippy.toml does not cover them.
#![allow(clippy::unwrap_used)]

use std::net::SocketAddr;
use std::path::Path;
use std::sync::Arc;

use axum::Router;
use axum::body::{Body, Bytes};
use axum::extract::connect_info::MockConnectInfo;
use axum::http::{HeaderMap, Request, StatusCode, header};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use server::auth::Auth;
use server::auth::cookies;
use server::auth::secret::RandomToken;
use server::github::{Descriptions, GithubClient};
use server::http::limits::Limits;
use server::http::{AppState, router};
use server::queue::{Queue, QueueConfig};
use server::rate_limit::ClientIp;
use server::store::audit::{self, Change, Person};
use server::store::users::{self, Identity};
use sqlx::PgPool;
use tower::ServiceExt;

const ADMIN_GITHUB_ID: i64 = 1001;

fn app(pool: PgPool) -> Router {
    app_with_admins(pool, vec![ADMIN_GITHUB_ID])
}

fn app_with_admins(pool: PgPool, admins: Vec<i64>) -> Router {
    let auth = Arc::new(Auth::new("http://localhost:8080".into(), None).with_admins(admins));
    let web_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/web");
    // Never started: these routes queue nothing.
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
        },
        &web_dir,
    )
    .layer(MockConnectInfo(SocketAddr::from(([127, 0, 0, 1], 40_000))))
}

/// A signed-in user: their id, login and session cookie.
struct User {
    id: i64,
    login: String,
    cookie: String,
}

async fn user(pool: &PgPool, github_id: i64, login: &str) -> User {
    let token = RandomToken::generate().unwrap();
    let identity = Identity {
        github_id,
        login: login.to_owned(),
        avatar_url: Some("https://avatars.githubusercontent.com/u/1".to_owned()),
    };
    let id = users::sign_in(pool, &identity, &token.hash())
        .await
        .unwrap();
    User {
        id,
        login: login.to_owned(),
        cookie: format!("{}={}", cookies::SESSION, token.as_str()),
    }
}

async fn admin(pool: &PgPool) -> User {
    user(pool, ADMIN_GITHUB_ID, "harbor-admin").await
}

struct Answer {
    status: StatusCode,
    headers: HeaderMap,
    bytes: Bytes,
}

impl Answer {
    fn json(&self) -> Value {
        serde_json::from_slice(&self.bytes).unwrap()
    }
}

async fn get(app: &Router, uri: &str, user: Option<&User>) -> Answer {
    let mut request = Request::get(uri);
    if let Some(user) = user {
        request = request.header(header::COOKIE, &user.cookie);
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
        bytes,
    }
}

/// Asserts that `uri` answers `user` exactly as an unknown route does.
async fn hidden(app: &Router, uri: &str, user: Option<&User>) {
    let unknown = get(app, "/api/no-such-route", user).await;
    let answer = get(app, uri, user).await;
    assert_eq!(unknown.status, StatusCode::NOT_FOUND);
    assert_eq!(answer.status, unknown.status, "{uri}");
    assert_eq!(answer.headers, unknown.headers, "{uri}");
    assert_eq!(answer.bytes, unknown.bytes, "{uri}");
}

const ADMIN_ROUTES: [&str; 3] = [
    "/api/admin/me",
    "/api/admin/audit",
    // Refused before its parameters are read.
    "/api/admin/audit?days=12",
];

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn the_admin_is_an_unknown_route_to_anyone_else(pool: PgPool) {
    let app = app(pool.clone());
    let someone = user(&pool, 2002, "someone").await;
    // The admin's login, under another GitHub account (a renamed login,
    // taken again).
    let impostor = user(&pool, 3003, "harbor-admin").await;
    for uri in ADMIN_ROUTES {
        hidden(&app, uri, None).await;
        hidden(&app, uri, Some(&someone)).await;
        hidden(&app, uri, Some(&impostor)).await;
    }
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn without_administrators_nobody_opens_the_admin(pool: PgPool) {
    let app = app(pool.clone());
    let no_admin_app = app_with_admins(pool.clone(), Vec::new());
    let would_be = admin(&pool).await;
    assert_eq!(
        get(&app, "/api/admin/me", Some(&would_be)).await.status,
        StatusCode::OK
    );
    hidden(&no_admin_app, "/api/admin/me", Some(&would_be)).await;
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn the_admin_sees_who_they_are_and_the_counts(pool: PgPool) {
    let app = app(pool.clone());
    let admin = admin(&pool).await;
    user(&pool, 2002, "someone").await;
    let answer = get(&app, "/api/admin/me", Some(&admin)).await;
    assert_eq!(answer.status, StatusCode::OK);
    assert_eq!(
        answer.headers.get(header::CACHE_CONTROL).unwrap(),
        "no-store"
    );
    assert_eq!(
        answer.json(),
        json!({
            "login": "harbor-admin",
            "avatarUrl": "https://avatars.githubusercontent.com/u/1",
            "users": 2,
            "building": 0,
        })
    );
}

/// Writes a line `days_ago`.
async fn line(pool: &PgPool, change: Change<'_>, days_ago: f64) {
    let mut conn = pool.acquire().await.unwrap();
    audit::record(&mut conn, &change).await.unwrap();
    sqlx::query(
        "UPDATE audit_log SET at = now() - $1 * interval '1 day'
         WHERE id = (SELECT max(id) FROM audit_log)",
    )
    .bind(days_ago)
    .execute(pool)
    .await
    .unwrap();
}

fn removed(target: &str) -> Change<'_> {
    Change {
        action: audit::action::OLD_COMMIT_REMOVED,
        target: Some(target),
        before: Some("Stored"),
        after: Some("deleted"),
        detail: Some("limit 3"),
        ..Change::default()
    }
}

fn blocked<'a>(actor: &'a User, target: &'a User, reason: &'a str) -> Change<'a> {
    Change {
        actor: Some(Person {
            id: actor.id,
            login: &actor.login,
        }),
        action: "user_blocked",
        user: Some(Person {
            id: target.id,
            login: &target.login,
        }),
        before: Some("Active"),
        after: Some("Blocked"),
        note: Some(reason),
        ..Change::default()
    }
}

/// The targets, or users concerned, of a page, in order.
fn targets(page: &Value) -> Vec<String> {
    page["lines"]
        .as_array()
        .unwrap()
        .iter()
        .map(|line| {
            line["target"]
                .as_str()
                .or(line["user"].as_str())
                .unwrap()
                .to_owned()
        })
        .collect()
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn the_audit_log_lists_the_newest_first_and_filters(pool: PgPool) {
    let app = app(pool.clone());
    let admin = admin(&pool).await;
    let lena = user(&pool, 2002, "lena-okafor").await;
    line(&pool, removed("acme/harbor · 0101010"), 1.0).await;
    line(&pool, blocked(&admin, &lena, "Scripted builds"), 2.0).await;
    line(&pool, removed("acme/50%_off · 0202020"), 10.0).await;
    line(&pool, removed("acme/ancient · 0303030"), 200.0).await;

    let page = get(&app, "/api/admin/audit", Some(&admin)).await;
    assert_eq!(page.status, StatusCode::OK);
    assert_eq!(page.headers.get(header::CACHE_CONTROL).unwrap(), "no-store");
    let page = page.json();
    assert_eq!(page["total"], 2);
    assert_eq!(page["page"], 1);
    assert_eq!(page["pageSize"], 25);
    assert_eq!(page["actors"], json!(["harbor-admin"]));
    assert_eq!(targets(&page), ["acme/harbor · 0101010", "lena-okafor"]);
    let block = &page["lines"][1];
    assert_eq!(block["by"], "harbor-admin");
    assert_eq!(block["action"], "user_blocked");
    assert_eq!(block["target"], Value::Null);
    assert_eq!(block["note"], "Scripted builds");
    assert_eq!(page["lines"][0]["by"], Value::Null);
    assert!(page["lines"][0]["at"].as_str().unwrap().ends_with('Z'));

    let ask = |query: &str| {
        let app = app.clone();
        let uri = format!("/api/admin/audit?{query}");
        let admin = &admin;
        async move { get(&app, &uri, Some(admin)).await.json() }
    };
    assert_eq!(targets(&ask("days=30").await).len(), 3);
    assert_eq!(targets(&ask("days=365").await).len(), 4);
    assert_eq!(
        targets(&ask("days=365&search=HARBOR").await),
        ["acme/harbor · 0101010"]
    );
    assert_eq!(
        targets(&ask("days=365&search=okafor").await),
        ["lena-okafor"]
    );
    // Wildcards are taken literally.
    assert_eq!(
        targets(&ask("days=365&search=50%25_").await),
        ["acme/50%_off · 0202020"]
    );
    assert_eq!(
        targets(&ask("days=365&search=_").await),
        ["acme/50%_off · 0202020"]
    );
    assert_eq!(
        targets(&ask("days=365&action=user_blocked").await),
        ["lena-okafor"]
    );
    assert_eq!(
        targets(&ask("days=365&by=Harbor-Admin").await),
        ["lena-okafor"]
    );
    assert_eq!(targets(&ask("days=365&by=@system").await).len(), 3);
    // A login can be "system": it names that account, not the system.
    assert_eq!(targets(&ask("days=365&by=system").await).len(), 0);
    assert_eq!(targets(&ask("days=365&by=nobody").await).len(), 0);
    let empty = ask("days=365&by=nobody").await;
    assert_eq!(empty["total"], 0);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn the_audit_log_pages_through(pool: PgPool) {
    let app = app(pool.clone());
    let admin = admin(&pool).await;
    let targets_written: Vec<String> = (0..30).map(|n| format!("acme/repo{n:02}")).collect();
    for (n, target) in targets_written.iter().enumerate() {
        line(
            &pool,
            removed(target),
            1.0 + f64::from(u8::try_from(n).unwrap()) / 100.0,
        )
        .await;
    }
    let first = get(&app, "/api/admin/audit", Some(&admin)).await.json();
    let second = get(&app, "/api/admin/audit?page=2", Some(&admin))
        .await
        .json();
    let beyond = get(&app, "/api/admin/audit?page=3", Some(&admin))
        .await
        .json();
    assert_eq!(first["total"], 30);
    assert_eq!(second["total"], 30);
    let mut all = targets(&first);
    assert_eq!(all.len(), 25);
    all.extend(targets(&second));
    assert_eq!(all, targets_written);
    // Lines expire while an admin reads: a page past the end is the last one.
    assert_eq!(first["page"], 1);
    assert_eq!(second["page"], 2);
    assert_eq!(beyond["page"], 2);
    assert_eq!(targets(&beyond), targets(&second));
    let nothing = get(&app, "/api/admin/audit?page=4&search=none", Some(&admin))
        .await
        .json();
    assert_eq!(nothing["page"], 1);
    assert_eq!(nothing["total"], 0);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_filter_that_makes_no_sense_is_refused(pool: PgPool) {
    let app = app(pool.clone());
    let admin = admin(&pool).await;
    let long = "a".repeat(101);
    for query in [
        "days=12".to_owned(),
        "days=week".to_owned(),
        "page=0".to_owned(),
        "page=-1".to_owned(),
        format!("search={long}"),
        format!("by={long}"),
    ] {
        let answer = get(&app, &format!("/api/admin/audit?{query}"), Some(&admin)).await;
        assert_eq!(answer.status, StatusCode::BAD_REQUEST, "{query}");
        assert_eq!(answer.json()["code"], "invalid_filter");
    }
}

async fn count_lines(pool: &PgPool) -> i64 {
    sqlx::query_scalar("SELECT count(*) FROM audit_log")
        .fetch_one(pool)
        .await
        .unwrap()
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn lines_are_kept_a_year(pool: PgPool) {
    line(&pool, removed("acme/recent"), 364.0).await;
    line(&pool, removed("acme/old"), 366.0).await;
    assert_eq!(audit::forget_old(&pool).await.unwrap(), 1);
    let left: Vec<String> = sqlx::query_scalar("SELECT target FROM audit_log")
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(left, ["acme/recent"]);
    assert_eq!(audit::forget_old(&pool).await.unwrap(), 0);
    assert_eq!(count_lines(&pool).await, 1);
}

type Row = (
    Option<i64>,
    Option<String>,
    Option<i64>,
    Option<String>,
    Option<String>,
);

/// Actor id and login, user id and login, note of every line, in order.
async fn rows(pool: &PgPool) -> Vec<Row> {
    sqlx::query_as(
        "SELECT actor_id, actor_login, user_id, user_login, note FROM audit_log ORDER BY id",
    )
    .fetch_all(pool)
    .await
    .unwrap()
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_deleted_account_becomes_deleted_user_in_the_log(pool: PgPool) {
    let admin = admin(&pool).await;
    let lena = user(&pool, 2002, "lena-okafor").await;
    let jonas = user(&pool, 2003, "jonas-weber").await;
    // Lena blocked, then Lena, as an admin of old, blocking Jonas.
    line(&pool, blocked(&admin, &lena, "Scripted builds"), 3.0).await;
    line(&pool, blocked(&lena, &jonas, "Spam"), 2.0).await;
    line(&pool, blocked(&admin, &jonas, "Again"), 1.0).await;
    line(&pool, removed("acme/harbor · 0101010"), 1.0).await;

    users::delete(&pool, lena.id).await.unwrap();

    let deleted = Some(audit::DELETED_USER.to_owned());
    let owned = |text: &str| Some(text.to_owned());
    assert_eq!(
        rows(&pool).await,
        [
            (
                Some(admin.id),
                owned("harbor-admin"),
                None,
                deleted.clone(),
                None
            ),
            (
                None,
                deleted,
                Some(jonas.id),
                owned("jonas-weber"),
                owned("Spam")
            ),
            (
                Some(admin.id),
                owned("harbor-admin"),
                Some(jonas.id),
                owned("jonas-weber"),
                owned("Again")
            ),
            (None, None, None, None, None),
        ]
    );
    // Not listed among those who acted.
    let app = app(pool.clone());
    let page = get(&app, "/api/admin/audit", Some(&admin)).await.json();
    assert_eq!(page["actors"], json!(["harbor-admin"]));
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_line_written_while_the_account_goes_is_forgotten_too(pool: PgPool) {
    let admin = admin(&pool).await;
    let lena = user(&pool, 2002, "lena-okafor").await;
    // A block of Lena, not yet committed when she deletes her account.
    let mut block = pool.begin().await.unwrap();
    audit::record(&mut block, &blocked(&admin, &lena, "Scripted builds"))
        .await
        .unwrap();
    let deleting = tokio::spawn({
        let pool = pool.clone();
        async move { users::delete(&pool, lena.id).await }
    });
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    assert!(!deleting.is_finished(), "the deletion waits for the block");
    block.commit().await.unwrap();
    deleting.await.unwrap().unwrap();

    assert_eq!(
        rows(&pool).await,
        [(
            Some(admin.id),
            Some("harbor-admin".to_owned()),
            None,
            Some(audit::DELETED_USER.to_owned()),
            None
        )]
    );
}
