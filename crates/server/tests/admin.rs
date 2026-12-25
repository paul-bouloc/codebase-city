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
use server::quota;
use server::rate_limit::ClientIp;
use server::settings;
use server::store::audit::{self, Change, Person};
use server::store::users::{self, Identity};
use server::views::Views;
use sqlx::PgPool;
use tower::ServiceExt;

const ADMIN_GITHUB_ID: i64 = 1001;

fn app(pool: PgPool) -> Router {
    app_with_admins(pool, vec![ADMIN_GITHUB_ID])
}

fn app_with_admins(pool: PgPool, admins: Vec<i64>) -> Router {
    app_on_volume(pool, admins, None)
}

fn app_on_volume(pool: PgPool, admins: Vec<i64>, database_volume: Option<u64>) -> Router {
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
            views: Views::default(),
            database_volume,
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
    send(app, Request::get(uri), user, Body::empty()).await
}

/// Puts `body` as JSON, from the site's own origin.
async fn put(app: &Router, uri: &str, user: Option<&User>, body: &Value) -> Answer {
    let request = Request::put(uri)
        .header(header::ORIGIN, "http://localhost:8080")
        .header(header::CONTENT_TYPE, "application/json");
    send(app, request, user, Body::from(body.to_string())).await
}

async fn send(
    app: &Router,
    mut request: axum::http::request::Builder,
    user: Option<&User>,
    body: Body,
) -> Answer {
    if let Some(user) = user {
        request = request.header(header::COOKIE, &user.cookie);
    }
    let response = app
        .clone()
        .oneshot(request.body(body).unwrap())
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

const ADMIN_ROUTES: [&str; 4] = [
    "/api/admin/me",
    "/api/admin/audit",
    "/api/admin/settings",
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
            "cities": 0,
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

/// The settings as the migrations leave them.
fn defaults() -> Value {
    json!({
        "userQuota": 10,
        "siteLimit": 200,
        "workers": 2,
        "archiveMb": 512,
        "unpackedGb": 2.5,
        "maxFiles": 50_000,
        "keptMb": 400,
        "downloadSeconds": 60,
        "analysisSeconds": 180,
        "commitsKept": 3,
        "maintenance": { "on": false, "until": null },
    })
}

fn with(changes: &Value) -> Value {
    let mut settings = defaults();
    for (key, value) in changes.as_object().unwrap() {
        settings[key] = value.clone();
    }
    settings
}

/// Target, before and after of the audit log's lines about settings, oldest
/// first.
async fn setting_lines(pool: &PgPool) -> Vec<(String, String, String)> {
    sqlx::query_as(
        "SELECT target, before, after FROM audit_log WHERE action = 'setting_changed' ORDER BY id",
    )
    .fetch_all(pool)
    .await
    .unwrap()
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn settings_start_at_the_values_of_old(pool: PgPool) {
    let app = app(pool.clone());
    let admin = admin(&pool).await;
    let answer = get(&app, "/api/admin/settings", Some(&admin)).await;
    assert_eq!(answer.status, StatusCode::OK);
    assert_eq!(answer.headers[header::CACHE_CONTROL], "no-store");
    assert_eq!(answer.json(), defaults());
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn only_an_administrator_saves_settings(pool: PgPool) {
    let app = app(pool.clone());
    let other = user(&pool, 2002, "lena-okafor").await;
    let unknown = put(&app, "/api/no-such-route", Some(&other), &defaults()).await;
    for user in [None, Some(&other)] {
        let answer = put(
            &app,
            "/api/admin/settings",
            user,
            &with(&json!({ "userQuota": 50 })),
        )
        .await;
        assert_eq!(answer.status, StatusCode::NOT_FOUND);
        assert_eq!(answer.bytes, unknown.bytes);
    }
    assert_eq!(settings::read(&pool).await.unwrap().user_quota, 10);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn settings_out_of_their_rules_are_refused_whole(pool: PgPool) {
    let app = app(pool.clone());
    let admin = admin(&pool).await;
    let answer = put(
        &app,
        "/api/admin/settings",
        Some(&admin),
        &with(&json!({ "userQuota": 20, "siteLimit": 8, "workers": 9, "archiveMb": 600 })),
    )
    .await;
    assert_eq!(answer.status, StatusCode::BAD_REQUEST);
    let body = answer.json();
    assert_eq!(body["code"], "invalid_settings");
    assert_eq!(
        body["fields"],
        json!({
            "siteLimit": "The daily site limit must be at least the per-user quota.",
            "workers": "Enter a number from 1 to 8.",
        })
    );
    // Nothing saved, not even the settings that were fine.
    assert_eq!(
        get(&app, "/api/admin/settings", Some(&admin)).await.json(),
        defaults()
    );
    assert!(setting_lines(&pool).await.is_empty());

    // A fraction where a whole number goes, or a field too many.
    for body in [
        with(&json!({ "userQuota": 2.5 })),
        with(&json!({ "colour": "red" })),
        json!({ "userQuota": 10 }),
    ] {
        let answer = put(&app, "/api/admin/settings", Some(&admin), &body).await;
        assert_eq!(answer.status, StatusCode::BAD_REQUEST, "{body}");
        assert_eq!(answer.json()["fields"], json!({}));
    }
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn saving_logs_each_setting_that_changed(pool: PgPool) {
    let app = app(pool.clone());
    let admin = admin(&pool).await;
    let wanted = with(&json!({ "siteLimit": 250, "unpackedGb": 3.25, "downloadSeconds": 90 }));
    let answer = put(&app, "/api/admin/settings", Some(&admin), &wanted).await;
    assert_eq!(answer.status, StatusCode::OK);
    assert_eq!(answer.json(), wanted);
    assert_eq!(
        get(&app, "/api/admin/settings", Some(&admin)).await.json(),
        wanted
    );
    let owned = |target: &str, before: &str, after: &str| {
        (target.to_owned(), before.to_owned(), after.to_owned())
    };
    assert_eq!(
        setting_lines(&pool).await,
        [
            owned("Daily site limit", "200", "250"),
            owned("Download timeout", "60 s", "90 s"),
            owned("Max unpacked size", "2.5 GB", "3.25 GB"),
        ]
    );
    let by: Vec<Option<String>> =
        sqlx::query_scalar("SELECT actor_login FROM audit_log ORDER BY id")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert!(by.iter().all(|by| by.as_deref() == Some("harbor-admin")));

    // The same again changes nothing, and logs nothing.
    put(&app, "/api/admin/settings", Some(&admin), &wanted).await;
    assert_eq!(setting_lines(&pool).await.len(), 3);
}

/// The time `hours` from now, to the minute, in UTC.
async fn in_hours(pool: &PgPool, hours: i32) -> String {
    in_minutes(pool, hours * 60).await
}

/// The time `minutes` from now, to the minute, in UTC.
async fn in_minutes(pool: &PgPool, minutes: i32) -> String {
    sqlx::query_scalar(
        r#"SELECT to_char((now() + make_interval(mins => $1)) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:00"Z"')"#,
    )
    .bind(minutes)
    .fetch_one(pool)
    .await
    .unwrap()
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn maintenance_takes_a_return_time_within_a_day(pool: PgPool) {
    let app = app(pool.clone());
    let admin = admin(&pool).await;
    let save = |maintenance: Value| {
        let app = app.clone();
        let admin = &admin;
        async move {
            put(
                &app,
                "/api/admin/settings",
                Some(admin),
                &with(&json!({ "maintenance": maintenance })),
            )
            .await
        }
    };

    // Too far, past, or not a time: refused.
    for until in [
        in_hours(&pool, 30).await,
        in_hours(&pool, -2).await,
        "3 PM".to_owned(),
    ] {
        let answer = save(json!({ "on": true, "until": until })).await;
        assert_eq!(answer.status, StatusCode::BAD_REQUEST, "{until}");
        assert_eq!(
            answer.json()["fields"]["maintenanceUntil"],
            "Enter a time within the next 24 hours."
        );
    }
    // A time without maintenance makes no sense.
    let answer = save(json!({ "on": false, "until": in_hours(&pool, 2).await })).await;
    assert_eq!(
        answer.json()["fields"]["maintenanceUntil"],
        "A return time needs maintenance mode on."
    );

    // A day and two minutes: the browser's clock may run a little ahead.
    let answer = save(json!({ "on": true, "until": in_minutes(&pool, 24 * 60 + 2).await })).await;
    assert_eq!(answer.status, StatusCode::OK);

    // On, back in two hours: building pauses, with the time.
    let until = in_hours(&pool, 2).await;
    let answer = save(json!({ "on": true, "until": until.replace(":00Z", ":00+00:00") })).await;
    assert_eq!(answer.status, StatusCode::OK);
    assert_eq!(
        answer.json()["maintenance"],
        json!({ "on": true, "until": until })
    );
    assert_eq!(
        quota::maintenance(&pool).await.unwrap(),
        Some(Some(until.clone()))
    );

    // Once the time has passed, the other settings still save, the time
    // kept as it was.
    sqlx::query(
        r#"UPDATE settings SET value = '{"until": "2026-01-01T09:00:00Z"}' WHERE key = 'maintenance'"#,
    )
    .execute(&pool)
    .await
    .unwrap();
    let passed = json!({ "on": true, "until": "2026-01-01T09:00:00Z" });
    let answer = put(
        &app,
        "/api/admin/settings",
        Some(&admin),
        &with(&json!({ "userQuota": 12, "maintenance": passed })),
    )
    .await;
    assert_eq!(answer.status, StatusCode::OK);
    assert_eq!(answer.json()["maintenance"], passed);

    // Off: building is back, and the time is gone.
    save(json!({ "on": false, "until": null })).await;
    assert_eq!(quota::maintenance(&pool).await.unwrap(), None);
    let lines = setting_lines(&pool).await;
    // The last save also puts the quota back.
    assert_eq!(lines.len(), 5, "{lines:?}");
    assert_eq!(lines[0].1, "off");
    assert!(lines[0].2.starts_with("on until ") && lines[0].2.ends_with(" UTC"));
    assert_eq!(lines[2].0, "Per-user quota");
    assert_eq!(
        lines[4],
        (
            "Maintenance mode".to_owned(),
            "on until 09:00 UTC".to_owned(),
            "off".to_owned()
        )
    );
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn the_admin_reads_the_settings_the_server_applies(pool: PgPool) {
    let someone = user(&pool, 2002, "lena-okafor").await;
    for (key, value) in [("quota_per_user_day", "500"), ("quota_site_day", "0")] {
        sqlx::query("UPDATE settings SET value = $2::jsonb WHERE key = $1")
            .bind(key)
            .bind(value)
            .execute(&pool)
            .await
            .unwrap();
    }
    let read = settings::read(&pool).await.unwrap();
    assert_eq!(read.user_quota, 200);
    assert_eq!(read.site_limit, 1);
    let account = quota::account(&pool, someone.id).await.unwrap().unwrap();
    assert_eq!(account.quota.limit, 200);
    // One analysis a day, none launched yet.
    assert!(!quota::site_limit_reached(&pool).await.unwrap());
}

// --- Users ---

/// Posts `body` as JSON, from the site's own origin.
async fn post(app: &Router, uri: &str, user: Option<&User>, body: &Value) -> Answer {
    let request = Request::post(uri)
        .header(header::ORIGIN, "http://localhost:8080")
        .header(header::CONTENT_TYPE, "application/json");
    send(app, request, user, Body::from(body.to_string())).await
}

/// An analysis of `acme/{repo}` launched by `user` `hours_ago`, in `state`
/// at `cost`, with `cpu_ms` of processor time. Returns its id.
async fn launched(
    pool: &PgPool,
    user: &User,
    repo: &str,
    state: &str,
    cost: i32,
    hours_ago: f64,
) -> i64 {
    sqlx::query_scalar(
        r#"
        WITH repo AS (
            INSERT INTO repos (owner, name) VALUES ('acme', $2)
            ON CONFLICT (lower(owner), lower(name)) DO UPDATE SET owner = EXCLUDED.owner
            RETURNING id
        )
        INSERT INTO analyses
            (repo_id, sha, committed_at, analyzer_version, state, stage, heartbeat_at,
             error, requested_by, cost, queued_at, started_at, finished_at, cpu_ms)
        SELECT repo.id, repeat('a', 40), now(), '1', $3,
            CASE WHEN $3 = 'building' THEN 'analyzing' END,
            CASE WHEN $3 = 'building' THEN now() END,
            CASE WHEN $3 = 'failed' THEN 'too_many_files' END,
            $1, $4,
            now() - $5 * interval '1 hour',
            CASE WHEN $3 <> 'queued' THEN now() - $5 * interval '1 hour' END,
            CASE WHEN $3 IN ('done', 'failed') THEN now() - $5 * interval '1 hour' + interval '90 seconds' END,
            CASE WHEN $3 IN ('done', 'failed') THEN 1500 ELSE 0 END
        FROM repo
        RETURNING analyses.id
        "#,
    )
    .bind(user.id)
    .bind(repo)
    .bind(state)
    .bind(cost)
    .bind(hours_ago)
    .fetch_one(pool)
    .await
    .unwrap()
}

async fn state_of(pool: &PgPool, id: i64) -> (String, i32) {
    sqlx::query_as("SELECT state, cost FROM analyses WHERE id = $1")
        .bind(id)
        .fetch_one(pool)
        .await
        .unwrap()
}

/// The actions, before → after and notes of the user lines of the log.
async fn user_lines(pool: &PgPool) -> Vec<(String, String, String, Option<String>)> {
    sqlx::query_as(
        "SELECT action, before || ' → ' || after, coalesce(detail, ''), note FROM audit_log
         WHERE action IN ('user_blocked', 'user_unblocked', 'usage_reset', 'quota_changed')
         ORDER BY id",
    )
    .fetch_all(pool)
    .await
    .unwrap()
}

fn logins(page: &Value) -> Vec<&str> {
    page["users"]
        .as_array()
        .unwrap()
        .iter()
        .map(|user| user["login"].as_str().unwrap())
        .collect()
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn the_users_are_an_unknown_route_to_anyone_else(pool: PgPool) {
    let app = app(pool.clone());
    let lena = user(&pool, 2001, "lena-okafor").await;
    for uri in [
        "/api/admin/users",
        "/api/admin/users/lena-okafor",
        "/api/admin/users/lena-okafor/analyses",
    ] {
        hidden(&app, uri, None).await;
        hidden(&app, uri, Some(&lena)).await;
    }
    let unknown = get(&app, "/api/no-such-route", Some(&lena)).await;
    for uri in [
        "/api/admin/users/lena-okafor/block",
        "/api/admin/users/lena-okafor/unblock",
        "/api/admin/users/lena-okafor/reset-usage",
    ] {
        let answer = post(&app, uri, Some(&lena), &json!({ "reason": "spam" })).await;
        assert_eq!(answer.status, StatusCode::NOT_FOUND, "{uri}");
        assert_eq!(answer.bytes, unknown.bytes, "{uri}");
    }
    let answer = put(
        &app,
        "/api/admin/users/lena-okafor/quota",
        Some(&lena),
        &json!({ "quota": 50 }),
    )
    .await;
    assert_eq!(answer.bytes, unknown.bytes);
    assert!(user_lines(&pool).await.is_empty());
    let quota: Option<i32> = sqlx::query_scalar("SELECT daily_quota FROM users WHERE id = $1")
        .bind(lena.id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(quota, None);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn the_users_list_sorts_filters_and_pages(pool: PgPool) {
    let app = app(pool.clone());
    let admin = admin(&pool).await;
    let lena = user(&pool, 2001, "lena-okafor").await;
    let li = user(&pool, 2002, "li-wei-chen").await;
    let theo = user(&pool, 2003, "Theo-Marchand").await;
    // Launched now: an hour ago may be yesterday.
    launched(&pool, &lena, "one", "done", 3, 0.0).await;
    launched(&pool, &li, "two", "done", 1, 0.0).await;
    launched(&pool, &li, "three", "failed", 0, 0.0).await;
    // Past 90 days: counts nowhere.
    launched(&pool, &theo, "four", "done", 2, 24.0 * 91.0).await;
    sqlx::query("UPDATE users SET blocked_at = now(), daily_quota = 25 WHERE id = $1")
        .bind(theo.id)
        .execute(&pool)
        .await
        .unwrap();

    let page = get(&app, "/api/admin/users", Some(&admin)).await.json();
    assert_eq!(page["total"], 4);
    assert_eq!(page["pageSize"], 25);
    // Today's units first, then by login.
    assert_eq!(
        logins(&page),
        [
            "lena-okafor",
            "li-wei-chen",
            "harbor-admin",
            "Theo-Marchand"
        ]
    );
    let li_row = &page["users"][1];
    assert_eq!(li_row["today"], 1);
    assert_eq!(li_row["limit"], 10);
    assert_eq!(li_row["total"], 2);
    assert_eq!(li_row["cpuMs"], 3000);
    assert_eq!(li_row["customQuota"], Value::Null);
    assert_eq!(li_row["githubId"], 2002);
    let theo_row = &page["users"][3];
    assert_eq!(theo_row["total"], 0);
    assert_eq!(theo_row["customQuota"], 25);
    assert_eq!(theo_row["limit"], 25);
    assert_eq!(theo_row["blocked"], true);

    let by = |query: &str| {
        let app = app.clone();
        let admin = &admin;
        let uri = format!("/api/admin/users?{query}");
        async move { get(&app, &uri, Some(admin)).await.json() }
    };
    assert_eq!(
        logins(&by("sort=login&order=asc").await),
        [
            "harbor-admin",
            "lena-okafor",
            "li-wei-chen",
            "Theo-Marchand"
        ]
    );
    assert_eq!(
        logins(&by("sort=login&order=desc").await),
        [
            "Theo-Marchand",
            "li-wei-chen",
            "lena-okafor",
            "harbor-admin"
        ]
    );
    assert_eq!(logins(&by("sort=total").await)[0], "li-wei-chen");
    assert_eq!(logins(&by("sort=quota").await)[0], "Theo-Marchand");
    assert_eq!(
        logins(&by("sort=status&order=asc").await)[3],
        "Theo-Marchand"
    );
    assert_eq!(logins(&by("status=blocked").await), ["Theo-Marchand"]);
    assert_eq!(by("status=active").await["total"], 3);
    assert_eq!(
        logins(&by("search=L").await),
        ["lena-okafor", "li-wei-chen"]
    );
    assert_eq!(by("search=%25").await["total"], 0);
    for sort in ["signedUp", "lastSeen", "cpu", "today"] {
        assert_eq!(
            by(&format!("sort={sort}&order=asc")).await["total"],
            4,
            "{sort}"
        );
    }
    // Past the end: the last page.
    assert_eq!(by("page=9").await["page"], 1);
    for query in ["sort=avatar", "status=gone", "order=up", "page=0"] {
        let answer = get(&app, &format!("/api/admin/users?{query}"), Some(&admin)).await;
        assert_eq!(answer.status, StatusCode::BAD_REQUEST, "{query}");
    }
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_user_is_found_by_login_or_github_id(pool: PgPool) {
    let app = app(pool.clone());
    let admin = admin(&pool).await;
    let lena = user(&pool, 48_213_377, "lena-okafor").await;
    // An old account that held the login before being renamed.
    let old = user(&pool, 2002, "lena-okafor").await;
    sqlx::query("UPDATE users SET last_seen_at = now() - interval '1 year' WHERE id = $1")
        .bind(old.id)
        .execute(&pool)
        .await
        .unwrap();

    let page = get(&app, "/api/admin/users/LENA-okafor", Some(&admin)).await;
    assert_eq!(page.status, StatusCode::OK);
    assert_eq!(page.json()["user"]["githubId"], 48_213_377);
    let page = get(&app, "/api/admin/users/2002", Some(&admin))
        .await
        .json();
    assert_eq!(page["user"]["githubId"], 2002);
    assert_eq!(page["defaultQuota"], 10);
    assert_eq!(page["block"], Value::Null);
    let _ = lena;

    let missing = get(&app, "/api/admin/users/nobody", Some(&admin)).await;
    assert_eq!(missing.status, StatusCode::NOT_FOUND);
    assert_eq!(missing.json()["code"], "no_such_user");
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn blocking_cancels_what_waits_and_keeps_the_reason(pool: PgPool) {
    let app = app(pool.clone());
    let admin = admin(&pool).await;
    let lena = user(&pool, 2001, "lena-okafor").await;
    let building = launched(&pool, &lena, "one", "building", 1, 0.5).await;
    let waiting = launched(&pool, &lena, "two", "queued", 1, 0.2).await;
    let joined = launched(&pool, &lena, "three", "queued", 1, 0.1).await;
    sqlx::query("UPDATE analyses SET joined = true WHERE id = $1")
        .bind(joined)
        .execute(&pool)
        .await
        .unwrap();

    let uri = "/api/admin/users/lena-okafor/block";
    for body in [
        json!({}),
        json!({ "reason": "  " }),
        json!({ "reason": "x".repeat(501) }),
    ] {
        let answer = post(&app, uri, Some(&admin), &body).await;
        assert_eq!(answer.status, StatusCode::BAD_REQUEST);
        assert_eq!(answer.json()["code"], "invalid_reason");
    }
    let reason = "Scripted builds of 40 forks.";
    let answer = post(
        &app,
        uri,
        Some(&admin),
        &json!({ "reason": format!(" {reason} ") }),
    )
    .await;
    assert_eq!(answer.status, StatusCode::OK);
    let page = answer.json();
    assert_eq!(page["changed"], true);
    assert_eq!(page["cancelled"], 1);
    assert_eq!(page["user"]["blocked"], true);
    assert_eq!(page["block"]["by"], "harbor-admin");
    assert_eq!(page["block"]["reason"], reason);

    assert_eq!(state_of(&pool, building).await, ("building".into(), 1));
    assert_eq!(state_of(&pool, waiting).await, ("cancelled".into(), 0));
    assert_eq!(state_of(&pool, joined).await, ("queued".into(), 1));
    let account = quota::account(&pool, lena.id).await.unwrap().unwrap();
    assert!(account.blocked);
    assert_eq!(
        user_lines(&pool).await,
        [(
            "user_blocked".into(),
            "active → blocked".into(),
            "1 queued analysis cancelled".into(),
            Some(reason.into())
        )]
    );

    // Blocked already: nothing written.
    let again = post(&app, uri, Some(&admin), &json!({ "reason": "again" }))
        .await
        .json();
    assert_eq!(again["changed"], false);
    assert_eq!(user_lines(&pool).await.len(), 1);

    let shown = get(&app, "/api/admin/users/lena-okafor", Some(&admin))
        .await
        .json();
    assert_eq!(shown["block"]["reason"], reason);

    let unblocked = post(
        &app,
        "/api/admin/users/lena-okafor/unblock",
        Some(&admin),
        &json!({}),
    )
    .await
    .json();
    assert_eq!(unblocked["changed"], true);
    assert_eq!(unblocked["block"], Value::Null);
    assert!(
        !quota::account(&pool, lena.id)
            .await
            .unwrap()
            .unwrap()
            .blocked
    );
    let again = post(
        &app,
        "/api/admin/users/lena-okafor/unblock",
        Some(&admin),
        &json!({}),
    )
    .await
    .json();
    assert_eq!(again["changed"], false);
    let lines = user_lines(&pool).await;
    assert_eq!(lines.len(), 2);
    assert_eq!(lines[1].0, "user_unblocked");
    assert_eq!(lines[1].1, "blocked → active");
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_reset_gives_the_day_back_but_not_to_the_site(pool: PgPool) {
    let app = app(pool.clone());
    let admin = admin(&pool).await;
    let lena = user(&pool, 2001, "lena-okafor").await;
    launched(&pool, &lena, "one", "done", 4, 0.0).await;
    launched(&pool, &lena, "two", "done", 3, 0.0).await;
    // Yesterday's use was never today's.
    launched(&pool, &lena, "three", "done", 5, 30.0).await;
    let site = || async {
        sqlx::query_scalar::<_, i64>(
            "SELECT sum(cost) FROM analyses WHERE queued_at >= date_trunc('day', now(), 'UTC')",
        )
        .fetch_one(&pool)
        .await
        .unwrap()
    };
    let site_before = site().await;

    let uri = "/api/admin/users/lena-okafor/reset-usage";
    let page = post(&app, uri, Some(&admin), &json!({})).await.json();
    assert_eq!(page["changed"], true);
    assert_eq!(page["user"]["today"], 0);
    let account = quota::account(&pool, lena.id).await.unwrap().unwrap();
    assert_eq!(account.quota.left, 10);
    assert_eq!(site().await, site_before);
    // The history keeps what each analysis cost.
    let history = get(&app, "/api/admin/users/lena-okafor/analyses", Some(&admin))
        .await
        .json();
    assert_eq!(history["total"], 3);
    assert_eq!(history["analyses"][0]["cost"], 3);

    // Launched after the reset: counts again.
    launched(&pool, &lena, "four", "done", 2, 0.0).await;
    let account = quota::account(&pool, lena.id).await.unwrap().unwrap();
    assert_eq!(account.quota.left, 8);

    let again = post(&app, uri, Some(&admin), &json!({})).await.json();
    assert_eq!(again["changed"], true);
    assert_eq!(
        post(&app, uri, Some(&admin), &json!({})).await.json()["changed"],
        false
    );
    let lines = user_lines(&pool).await;
    assert_eq!(
        lines.iter().map(|line| line.1.as_str()).collect::<Vec<_>>(),
        ["7 → 0", "2 → 0"]
    );
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_quota_of_its_own_or_the_default(pool: PgPool) {
    let app = app(pool.clone());
    let admin = admin(&pool).await;
    let lena = user(&pool, 2001, "lena-okafor").await;
    let uri = "/api/admin/users/lena-okafor/quota";
    for body in [
        json!({ "quota": 201 }),
        json!({ "quota": -1 }),
        json!({ "quota": "5" }),
        json!({}),
    ] {
        let answer = put(&app, uri, Some(&admin), &body).await;
        assert_eq!(answer.status, StatusCode::BAD_REQUEST, "{body}");
        assert_eq!(answer.json()["code"], "invalid_quota");
    }
    let page = put(&app, uri, Some(&admin), &json!({ "quota": 25 }))
        .await
        .json();
    assert_eq!(page["user"]["customQuota"], 25);
    assert_eq!(page["user"]["limit"], 25);
    assert_eq!(
        quota::account(&pool, lena.id)
            .await
            .unwrap()
            .unwrap()
            .quota
            .limit,
        25
    );
    assert_eq!(
        put(&app, uri, Some(&admin), &json!({ "quota": 25 }))
            .await
            .json()["changed"],
        false
    );
    put(&app, uri, Some(&admin), &json!({ "quota": 0 })).await;
    let page = put(&app, uri, Some(&admin), &json!({ "quota": null }))
        .await
        .json();
    assert_eq!(page["user"]["customQuota"], Value::Null);
    assert_eq!(page["user"]["limit"], 10);
    assert_eq!(
        user_lines(&pool)
            .await
            .iter()
            .map(|line| line.1.as_str())
            .collect::<Vec<_>>(),
        [
            "default (10) → custom (25)",
            "custom (25) → custom (0)",
            "custom (0) → default (10)"
        ]
    );
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn the_history_covers_90_days_newest_first(pool: PgPool) {
    let app = app(pool.clone());
    let admin = admin(&pool).await;
    let lena = user(&pool, 2001, "lena-okafor").await;
    for hour in 0..30 {
        launched(
            &pool,
            &lena,
            &format!("repo-{hour}"),
            "done",
            1,
            f64::from(hour),
        )
        .await;
    }
    launched(&pool, &lena, "old", "done", 1, 24.0 * 91.0).await;
    launched(&pool, &lena, "broken", "failed", 0, 0.5).await;

    let uri = "/api/admin/users/lena-okafor/analyses";
    let first = get(&app, uri, Some(&admin)).await.json();
    assert_eq!(first["total"], 31);
    assert_eq!(first["analyses"].as_array().unwrap().len(), 25);
    assert_eq!(first["analyses"][0]["repo"], "acme/repo-0");
    let failed = &first["analyses"][1];
    assert_eq!(failed["repo"], "acme/broken");
    assert_eq!(failed["state"], "failed");
    assert_eq!(failed["error"], "too_many_files");
    assert_eq!(failed["durationMs"], 90_000);
    let second = get(&app, &format!("{uri}?page=2"), Some(&admin))
        .await
        .json();
    assert_eq!(second["page"], 2);
    assert_eq!(second["analyses"].as_array().unwrap().len(), 6);
    assert_eq!(
        get(&app, &format!("{uri}?page=0"), Some(&admin))
            .await
            .status,
        StatusCode::BAD_REQUEST
    );
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_wrong_method_is_an_unknown_route_too(pool: PgPool) {
    let app = app(pool.clone());
    let lena = user(&pool, 2001, "lena-okafor").await;
    let admin = admin(&pool).await;
    for who in [None, Some(&lena), Some(&admin)] {
        let unknown = get(&app, "/api/no-such-route", who).await;
        for uri in [
            "/api/admin/users/lena-okafor/block",
            "/api/admin/users/lena-okafor/quota",
            "/api/admin/me",
        ] {
            let request = Request::delete(uri).header(header::ORIGIN, "http://localhost:8080");
            let answer = send(&app, request, who, Body::empty()).await;
            assert_eq!(answer.status, StatusCode::NOT_FOUND, "{uri}");
            assert_eq!(answer.headers, unknown.headers, "{uri}");
            assert_eq!(answer.bytes, unknown.bytes, "{uri}");
        }
    }
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn every_sort_pages_through_every_user_once(pool: PgPool) {
    let app = app(pool.clone());
    let admin = admin(&pool).await;
    for n in 0..30 {
        let someone = user(&pool, 3000 + n, &format!("sailor-{n:02}")).await;
        if n % 3 == 0 {
            launched(&pool, &someone, &format!("repo-{n}"), "done", 1, 1.0).await;
        }
    }
    for sort in [
        "login", "signedUp", "lastSeen", "status", "today", "total", "cpu", "quota",
    ] {
        for order in ["asc", "desc"] {
            let mut seen = Vec::new();
            for page in [1, 2] {
                let uri = format!("/api/admin/users?sort={sort}&order={order}&page={page}");
                let answer = get(&app, &uri, Some(&admin)).await.json();
                assert_eq!(answer["page"], page, "{uri}");
                seen.extend(logins(&answer).into_iter().map(str::to_owned));
            }
            assert_eq!(seen.len(), 31, "{sort} {order}");
            let mut unique = seen.clone();
            unique.sort();
            unique.dedup();
            assert_eq!(unique.len(), 31, "{sort} {order}: {seen:?}");
            if sort == "login" {
                let mut sorted = seen.clone();
                sorted.sort_by_key(|login| login.to_lowercase());
                if order == "desc" {
                    sorted.reverse();
                }
                assert_eq!(seen, sorted);
            }
        }
    }
}

// --- Analyses ---

/// The action, target, before → after and detail of the analysis lines of
/// the log.
async fn analysis_lines(pool: &PgPool) -> Vec<(String, String, String, String)> {
    sqlx::query_as(
        "SELECT action, target, before || ' → ' || after, coalesce(detail, '') FROM audit_log
         WHERE action IN ('analysis_cancelled', 'analysis_retried')
         ORDER BY id",
    )
    .fetch_all(pool)
    .await
    .unwrap()
}

fn analysis_ids(page: &Value) -> Vec<i64> {
    page["analyses"]
        .as_array()
        .unwrap()
        .iter()
        .map(|analysis| analysis["id"].as_i64().unwrap())
        .collect()
}

/// Units launched today on the whole site.
async fn site_today(pool: &PgPool) -> i64 {
    sqlx::query_scalar(
        "SELECT coalesce(sum(cost), 0) FROM analyses
         WHERE queued_at >= date_trunc('day', now(), 'UTC')",
    )
    .fetch_one(pool)
    .await
    .unwrap()
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn the_analyses_are_an_unknown_route_to_anyone_else(pool: PgPool) {
    let app = app(pool.clone());
    let lena = user(&pool, 2001, "lena-okafor").await;
    let failed = launched(&pool, &lena, "one", "failed", 0, 0.1).await;
    let waiting = launched(&pool, &lena, "two", "queued", 1, 0.1).await;
    hidden(&app, "/api/admin/analyses", None).await;
    hidden(&app, "/api/admin/analyses", Some(&lena)).await;
    hidden(&app, &format!("/api/admin/analyses/{failed}"), None).await;
    hidden(&app, &format!("/api/admin/analyses/{failed}"), Some(&lena)).await;
    let unknown = get(&app, "/api/no-such-route", Some(&lena)).await;
    for uri in [
        format!("/api/admin/analyses/{waiting}/cancel"),
        format!("/api/admin/analyses/{failed}/retry"),
    ] {
        for who in [None, Some(&lena)] {
            let answer = post(&app, &uri, who, &json!({})).await;
            assert_eq!(answer.status, StatusCode::NOT_FOUND, "{uri}");
            assert_eq!(answer.bytes, unknown.bytes, "{uri}");
        }
    }
    assert_eq!(state_of(&pool, waiting).await, ("queued".into(), 1));
    assert_eq!(rows_of_analyses(&pool).await, 2);
    assert!(analysis_lines(&pool).await.is_empty());
}

async fn rows_of_analyses(pool: &PgPool) -> i64 {
    sqlx::query_scalar("SELECT count(*) FROM analyses")
        .fetch_one(pool)
        .await
        .unwrap()
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn the_analyses_list_filters_and_pages_newest_first(pool: PgPool) {
    let app = app(pool.clone());
    let admin = admin(&pool).await;
    let lena = user(&pool, 2001, "lena-okafor").await;
    let ines = user(&pool, 2002, "ines-duarte").await;
    // Launched now, one after the other, so that they stay today.
    let done = launched(&pool, &lena, "harbor", "done", 2, 0.0).await;
    let failed = launched(&pool, &ines, "dock", "failed", 0, 0.0).await;
    let building = launched(&pool, &lena, "pier", "building", 1, 0.0).await;
    let waiting = launched(&pool, &ines, "quay", "queued", 1, 0.0).await;
    let yesterday = launched(&pool, &lena, "old-harbor", "done", 1, 30.0).await;
    let last_week = launched(&pool, &lena, "older", "done", 1, 24.0 * 10.0).await;
    let long_ago = launched(&pool, &lena, "oldest", "done", 1, 24.0 * 40.0).await;

    let list = |query: &'static str| {
        let app = app.clone();
        let admin = &admin;
        async move {
            let answer = get(&app, &format!("/api/admin/analyses{query}"), Some(admin)).await;
            assert_eq!(answer.status, StatusCode::OK, "{query}");
            answer.json()
        }
    };
    // The last 30 days by default.
    assert_eq!(analysis_ids(&list("").await).len(), 6);
    let today = list("?period=today").await;
    assert_eq!(analysis_ids(&today), [waiting, building, failed, done]);
    assert_eq!(today["total"], 4);
    assert_eq!(today["pageSize"], 25);
    let row = &today["analyses"][2];
    assert_eq!(row["repo"], "acme/dock");
    assert_eq!(row["sha"], "a".repeat(40));
    assert_eq!(row["launcher"], "ines-duarte");
    assert_eq!(row["state"], "failed");
    assert_eq!(row["failure"], "too_many_files");
    assert_eq!(row["limit"], 50_000);
    assert_eq!(row["durationMs"], 90_000);
    assert_eq!(row["charged"], true);
    assert_eq!(today["analyses"][0]["durationMs"], Value::Null);
    assert_eq!(today["analyses"][1]["stage"], "analyzing");
    assert!(today["analyses"][1]["durationMs"].as_i64().unwrap() > 0);

    assert_eq!(analysis_ids(&list("?period=7d").await).len(), 5);
    assert_eq!(analysis_ids(&list("?period=30d").await).len(), 6);
    let all = list("?period=all").await;
    assert_eq!(all["total"], 7);
    assert_eq!(analysis_ids(&all)[4..], [yesterday, last_week, long_ago]);

    let chosen = list("?status=queued,failed").await;
    assert_eq!(analysis_ids(&chosen), [waiting, failed]);
    assert!(analysis_ids(&list("?status=").await).is_empty());
    assert_eq!(analysis_ids(&list("?user=INES").await), [waiting, failed]);
    assert_eq!(analysis_ids(&list("?repo=acme/pi").await), [building]);
    assert_eq!(
        analysis_ids(&list("?period=all&user=lena&repo=old&status=done").await),
        [yesterday, last_week, long_ago]
    );
    // Wildcards are taken literally.
    assert!(analysis_ids(&list("?repo=%25").await).is_empty());

    for query in [
        "?status=running",
        "?period=year",
        "?page=0",
        "?status=done,,failed",
    ] {
        let answer = get(&app, &format!("/api/admin/analyses{query}"), Some(&admin)).await;
        assert_eq!(answer.status, StatusCode::BAD_REQUEST, "{query}");
        assert_eq!(answer.json()["code"], "invalid_filter");
    }
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn the_analyses_page_through_each_once(pool: PgPool) {
    let app = app(pool.clone());
    let admin = admin(&pool).await;
    let lena = user(&pool, 2001, "lena-okafor").await;
    let mut ids = Vec::new();
    for n in 0..30 {
        // Same time for some: the id breaks the tie.
        let minutes = f64::from(n / 2) / 60.0;
        ids.push(launched(&pool, &lena, &format!("repo-{n}"), "done", 1, minutes).await);
    }
    let mut seen = Vec::new();
    for page in [1, 2] {
        let uri = format!("/api/admin/analyses?page={page}");
        let answer = get(&app, &uri, Some(&admin)).await.json();
        assert_eq!(answer["page"], page);
        assert_eq!(answer["total"], 30);
        seen.extend(analysis_ids(&answer));
    }
    // Fewer minutes ago first; at the same time, the later id first.
    let newest_first: Vec<i64> = ids
        .chunks(2)
        .flat_map(|pair| pair.iter().rev().copied())
        .collect();
    assert_eq!(seen, newest_first);
    // Past the last page: the last one.
    let past = get(&app, "/api/admin/analyses?page=9", Some(&admin))
        .await
        .json();
    assert_eq!(past["page"], 2);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn the_admin_cancels_and_refunds_what_waits_or_builds(pool: PgPool) {
    let app = app(pool.clone());
    let admin = admin(&pool).await;
    let lena = user(&pool, 2001, "lena-okafor").await;
    let waiting = launched(&pool, &lena, "harbor", "queued", 1, 0.1).await;
    // Others follow it: an admin cancels it all the same.
    sqlx::query("UPDATE analyses SET joined = true WHERE id = $1")
        .bind(waiting)
        .execute(&pool)
        .await
        .unwrap();
    let building = launched(&pool, &lena, "dock", "building", 1, 0.1).await;
    // Counted: launched now, to be of today.
    let done = launched(&pool, &lena, "pier", "done", 2, 0.0).await;

    let answer = post(
        &app,
        &format!("/api/admin/analyses/{waiting}/cancel"),
        Some(&admin),
        &json!({}),
    )
    .await;
    assert_eq!(answer.status, StatusCode::OK);
    let acted = answer.json();
    assert_eq!(acted["outcome"], "cancelled");
    assert_eq!(acted["analysis"]["state"], "cancelled");
    assert_eq!(acted["analysis"]["cancelledBy"], "admin");
    assert_eq!(acted["analysis"]["cost"], 0);
    assert_eq!(state_of(&pool, waiting).await, ("cancelled".into(), 0));

    let cancelled = post(
        &app,
        &format!("/api/admin/analyses/{building}/cancel"),
        Some(&admin),
        &json!({}),
    )
    .await;
    assert_eq!(cancelled.status, StatusCode::OK);
    assert_eq!(state_of(&pool, building).await, ("cancelled".into(), 0));
    let account = quota::account(&pool, lena.id).await.unwrap().unwrap();
    assert_eq!(account.quota.left, 8);

    // Its launcher reads who cancelled it.
    let followed = get(&app, &format!("/api/analyses/{building}"), Some(&lena))
        .await
        .json();
    assert_eq!(followed["cancelledBy"], "admin");
    assert_eq!(followed["refunded"], true);

    for (id, code) in [(done, "not_cancellable"), (waiting, "not_cancellable")] {
        let refused = post(
            &app,
            &format!("/api/admin/analyses/{id}/cancel"),
            Some(&admin),
            &json!({}),
        )
        .await;
        assert_eq!(refused.status, StatusCode::CONFLICT);
        assert_eq!(refused.json()["code"], code);
        assert_eq!(refused.json()["analysis"]["id"], id);
    }
    let unknown = post(
        &app,
        "/api/admin/analyses/999999/cancel",
        Some(&admin),
        &json!({}),
    )
    .await;
    assert_eq!(unknown.status, StatusCode::NOT_FOUND);
    assert_eq!(unknown.json()["code"], "no_such_analysis");

    let short = "a".repeat(7);
    assert_eq!(
        analysis_lines(&pool).await,
        [
            (
                "analysis_cancelled".into(),
                format!("acme/harbor · {short}"),
                "Queued → Cancelled".into(),
                "refunded".into()
            ),
            (
                "analysis_cancelled".into(),
                format!("acme/dock · {short}"),
                "Building → Cancelled".into(),
                "refunded".into()
            ),
        ]
    );
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_retry_runs_the_same_commit_at_no_cost_but_for_the_site(pool: PgPool) {
    let app = app(pool.clone());
    let admin = admin(&pool).await;
    let lena = user(&pool, 2001, "lena-okafor").await;
    // Her day is used up, and she has one of her own under way.
    sqlx::query("UPDATE users SET daily_quota = 2 WHERE id = $1")
        .bind(lena.id)
        .execute(&pool)
        .await
        .unwrap();
    let failed = launched(&pool, &lena, "harbor", "failed", 0, 0.2).await;
    launched(&pool, &lena, "dock", "done", 1, 0.0).await;
    launched(&pool, &lena, "pier", "queued", 1, 0.0).await;
    let site_before = site_today(&pool).await;

    let uri = format!("/api/admin/analyses/{failed}/retry");
    let answer = post(&app, &uri, Some(&admin), &json!({})).await;
    assert_eq!(answer.status, StatusCode::OK, "{:?}", answer.json());
    let acted = answer.json();
    assert_eq!(acted["outcome"], "queued");
    let retry = &acted["analysis"];
    assert_eq!(retry["state"], "queued");
    assert_eq!(retry["repo"], "acme/harbor");
    assert_eq!(retry["sha"], "a".repeat(40));
    assert_eq!(retry["launcher"], "lena-okafor");
    assert_eq!(retry["charged"], false);
    assert_eq!(retry["cost"], 1);
    let retry_id = retry["id"].as_i64().unwrap();

    // Nothing more for her; one more unit for the site.
    let account = quota::account(&pool, lena.id).await.unwrap().unwrap();
    assert_eq!(account.quota.left, 0);
    assert_eq!(site_today(&pool).await, site_before + 1);
    let user_page = get(&app, "/api/admin/users/lena-okafor", Some(&admin))
        .await
        .json();
    assert_eq!(user_page["user"]["today"], 2);

    let listed = get(&app, "/api/admin/analyses?status=failed", Some(&admin))
        .await
        .json();
    assert_eq!(listed["analyses"][0]["retriedAs"], retry_id);

    // A failure is retried once.
    let again = post(&app, &uri, Some(&admin), &json!({})).await;
    assert_eq!(again.status, StatusCode::CONFLICT);
    assert_eq!(again.json()["code"], "not_retryable");
    let done = launched(&pool, &lena, "quay", "done", 1, 0.0).await;
    let refused = post(
        &app,
        &format!("/api/admin/analyses/{done}/retry"),
        Some(&admin),
        &json!({}),
    )
    .await;
    assert_eq!(refused.status, StatusCode::CONFLICT);

    assert_eq!(
        analysis_lines(&pool).await,
        [(
            "analysis_retried".into(),
            format!("acme/harbor · {}", "a".repeat(7)),
            "Failed → Queued".into(),
            "at no cost to lena-okafor".into()
        )]
    );
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_retry_joins_the_analysis_under_way_or_finds_the_city(pool: PgPool) {
    let app = app(pool.clone());
    let admin = admin(&pool).await;
    let lena = user(&pool, 2001, "lena-okafor").await;
    let ines = user(&pool, 2002, "ines-duarte").await;
    let failed = launched(&pool, &lena, "harbor", "failed", 0, 0.2).await;
    let building = launched(&pool, &ines, "harbor", "building", 1, 0.1).await;

    let joined = post(
        &app,
        &format!("/api/admin/analyses/{failed}/retry"),
        Some(&admin),
        &json!({}),
    )
    .await
    .json();
    assert_eq!(joined["outcome"], "joined");
    assert_eq!(joined["analysis"]["id"], building);
    let followed: bool = sqlx::query_scalar("SELECT joined FROM analyses WHERE id = $1")
        .bind(building)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(followed);
    assert_eq!(rows_of_analyses(&pool).await, 2);
    let line = analysis_lines(&pool).await.remove(0);
    assert_eq!(line.2, "Failed → Building");
    assert_eq!(line.3, "joined the analysis under way");

    // Its city stored meanwhile: nothing to run, nothing written.
    let dock = launched(&pool, &lena, "dock", "failed", 0, 0.1).await;
    let mut result: model::AnalysisResult = serde_json::from_str(include_str!(
        "../../../web/src/data/generated/sample-result.json"
    ))
    .unwrap();
    result.repo.owner = "acme".to_owned();
    result.repo.name = "dock".to_owned();
    result.sha = "a".repeat(40);
    result.analyzer_version = analyzer::ANALYZER_VERSION.to_owned();
    let encoded = server::store::results::encode(&result).unwrap();
    server::store::results::save(&pool, &encoded, server::store::results::Dates::default())
        .await
        .unwrap();
    let stored = post(
        &app,
        &format!("/api/admin/analyses/{dock}/retry"),
        Some(&admin),
        &json!({}),
    )
    .await
    .json();
    assert_eq!(stored["outcome"], "stored");
    assert_eq!(stored["analysis"], Value::Null);
    assert_eq!(rows_of_analyses(&pool).await, 3);
    assert_eq!(analysis_lines(&pool).await.len(), 1);

    // Under way again by its own launcher: still theirs to cancel.
    let pier = launched(&pool, &lena, "pier", "failed", 0, 0.1).await;
    let own = launched(&pool, &lena, "pier", "queued", 1, 0.0).await;
    let rejoined = post(
        &app,
        &format!("/api/admin/analyses/{pier}/retry"),
        Some(&admin),
        &json!({}),
    )
    .await
    .json();
    assert_eq!(rejoined["outcome"], "joined");
    let joined: bool = sqlx::query_scalar("SELECT joined FROM analyses WHERE id = $1")
        .bind(own)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(!joined);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_blocked_launcher_s_failure_is_not_retried(pool: PgPool) {
    let app = app(pool.clone());
    let admin = admin(&pool).await;
    let lena = user(&pool, 2001, "lena-okafor").await;
    let failed = launched(&pool, &lena, "harbor", "failed", 0, 0.2).await;
    sqlx::query("UPDATE users SET blocked_at = now() WHERE id = $1")
        .bind(lena.id)
        .execute(&pool)
        .await
        .unwrap();
    let answer = post(
        &app,
        &format!("/api/admin/analyses/{failed}/retry"),
        Some(&admin),
        &json!({}),
    )
    .await;
    assert_eq!(answer.status, StatusCode::CONFLICT);
    assert_eq!(answer.json()["code"], "launcher_blocked");
    assert_eq!(rows_of_analyses(&pool).await, 1);
    assert!(analysis_lines(&pool).await.is_empty());
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_free_retry_cancelled_was_never_refunded(pool: PgPool) {
    let app = app(pool.clone());
    let admin = admin(&pool).await;
    let lena = user(&pool, 2001, "lena-okafor").await;
    let failed = launched(&pool, &lena, "harbor", "failed", 0, 0.2).await;
    let retried = post(
        &app,
        &format!("/api/admin/analyses/{failed}/retry"),
        Some(&admin),
        &json!({}),
    )
    .await
    .json();
    let retry = retried["analysis"]["id"].as_i64().unwrap();
    post(
        &app,
        &format!("/api/admin/analyses/{retry}/cancel"),
        Some(&admin),
        &json!({}),
    )
    .await;
    let followed = get(&app, &format!("/api/analyses/{retry}"), Some(&lena))
        .await
        .json();
    assert_eq!(followed["cancelledBy"], "admin");
    assert_eq!(followed["refunded"], false);
    assert_eq!(followed["cost"], 0);
    let lines = analysis_lines(&pool).await;
    assert_eq!(lines[1].0, "analysis_cancelled");
    assert_eq!(lines[1].3, "");
    // Her page shows what it took from her: nothing.
    let history = get(&app, "/api/admin/users/lena-okafor/analyses", Some(&admin))
        .await
        .json();
    assert_eq!(history["analyses"][0]["id"], retry);
    assert_eq!(history["analyses"][0]["charged"], false);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_block_cancels_as_an_admin(pool: PgPool) {
    let app = app(pool.clone());
    let admin = admin(&pool).await;
    let lena = user(&pool, 2001, "lena-okafor").await;
    let waiting = launched(&pool, &lena, "harbor", "queued", 1, 0.1).await;
    post(
        &app,
        "/api/admin/users/lena-okafor/block",
        Some(&admin),
        &json!({ "reason": "spam" }),
    )
    .await;
    let followed = get(&app, &format!("/api/analyses/{waiting}"), Some(&lena))
        .await
        .json();
    assert_eq!(followed["state"], "cancelled");
    assert_eq!(followed["cancelledBy"], "admin");
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn the_detail_of_an_analysis_tells_how_its_last_run_went(pool: PgPool) {
    let app = app(pool.clone());
    let admin = admin(&pool).await;
    let lena = user(&pool, 2001, "lena-okafor").await;
    let done = launched(&pool, &lena, "harbor", "done", 2, 0.05).await;
    let old = launched(&pool, &lena, "dock", "failed", 0, 0.04).await;
    sqlx::query(
        r#"UPDATE analyses SET report = $2::jsonb, queued_at = started_at - interval '72 seconds'
           WHERE id = $1"#,
    )
    .bind(done)
    .bind(json!({
        "limits": {"archiveBytes": 512, "unpackedBytes": 2048, "keptBytes": 400, "keptFiles": 50000},
        "steps": [
            {"step": "downloading", "startMs": 0, "endMs": 21000},
            {"step": "reading", "startMs": 21000, "endMs": null}
        ],
        "sizes": {"archive": 38},
        "files": {"kept": 15212, "read": 14000, "parsed": 13000, "generated": 2100,
                  "tooLarge": 14, "notAnalyzed": 197, "vendored": 1650, "minified": 3,
                  "binary": 140, "deep": 0},
        "graph": null
    }).to_string())
    .execute(&pool)
    .await
    .unwrap();

    let answer = get(&app, &format!("/api/admin/analyses/{done}"), Some(&admin)).await;
    assert_eq!(answer.status, StatusCode::OK);
    let detail = answer.json();
    assert_eq!(detail["analysis"]["id"], done);
    assert_eq!(detail["analysis"]["repo"], "acme/harbor");
    assert_eq!(detail["analysis"]["launcher"], "lena-okafor");
    assert_eq!(detail["analysis"]["files"], 15212);
    assert_eq!(detail["queuedMs"], 72000);
    assert!(detail["finishedAt"].is_string());
    assert_eq!(detail["cityStored"], false);
    let report = &detail["report"];
    assert_eq!(report["steps"][1]["step"], "reading");
    assert_eq!(report["steps"][1]["endMs"], Value::Null);
    assert_eq!(report["sizes"]["archive"], 38);
    assert_eq!(report["sizes"]["stored"], Value::Null);
    assert_eq!(report["files"]["notAnalyzed"], 197);
    assert_eq!(report["graph"], Value::Null);
    assert_eq!(report["limits"]["keptFiles"], 50000);

    // Run before reports were kept: what the row says, and no report.
    let answer = get(&app, &format!("/api/admin/analyses/{old}"), Some(&admin)).await;
    assert_eq!(answer.status, StatusCode::OK);
    let detail = answer.json();
    assert_eq!(detail["analysis"]["failure"], "too_many_files");
    assert_eq!(detail["analysis"]["files"], Value::Null);
    assert_eq!(detail["report"], Value::Null);

    // The list shows the files too.
    let listed = get(&app, "/api/admin/analyses", Some(&admin)).await.json();
    let files: Vec<&Value> = listed["analyses"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| &row["files"])
        .collect();
    assert_eq!(files, [&Value::Null, &json!(15212)]);

    // A value that is not a count, written by hand, leaves the list whole.
    sqlx::query(r#"UPDATE analyses SET report = '{"files":{"kept":"many"}}' WHERE id = $1"#)
        .bind(old)
        .execute(&pool)
        .await
        .unwrap();
    let listed = get(&app, "/api/admin/analyses", Some(&admin)).await;
    assert_eq!(listed.status, StatusCode::OK);

    for uri in ["/api/admin/analyses/999999", "/api/admin/analyses/abc"] {
        let answer = get(&app, uri, Some(&admin)).await;
        assert_eq!(answer.status, StatusCode::NOT_FOUND, "{uri}");
        assert_eq!(answer.json()["code"], "no_such_analysis", "{uri}");
    }
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn the_time_in_line_runs_until_the_start_or_the_end(pool: PgPool) {
    let app = app(pool.clone());
    let admin = admin(&pool).await;
    let lena = user(&pool, 2001, "lena-okafor").await;
    let waiting = launched(&pool, &lena, "harbor", "queued", 1, 0.0).await;
    let gone = launched(&pool, &lena, "dock", "cancelled", 0, 0.0).await;
    sqlx::query("UPDATE analyses SET queued_at = now() - interval '4 minutes' WHERE id = $1;")
        .bind(waiting)
        .execute(&pool)
        .await
        .unwrap();
    // Cancelled after 3 minutes in line, never started.
    sqlx::query(
        "UPDATE analyses SET queued_at = now() - interval '5 minutes',
         finished_at = now() - interval '2 minutes', started_at = NULL WHERE id = $1",
    )
    .bind(gone)
    .execute(&pool)
    .await
    .unwrap();

    let queued_ms = |detail: Value| detail["queuedMs"].as_i64().unwrap();
    let wait = queued_ms(
        get(
            &app,
            &format!("/api/admin/analyses/{waiting}"),
            Some(&admin),
        )
        .await
        .json(),
    );
    assert!((240_000..250_000).contains(&wait), "{wait}");
    let cancelled = queued_ms(
        get(&app, &format!("/api/admin/analyses/{gone}"), Some(&admin))
            .await
            .json(),
    );
    assert_eq!(cancelled, 180_000);
}

// --- Dashboard ---

async fn dashboard(app: &Router, admin: &User) -> Value {
    let answer = get(app, "/api/admin/dashboard", Some(admin)).await;
    assert_eq!(answer.status, StatusCode::OK);
    assert_eq!(
        answer.headers.get(header::CACHE_CONTROL).unwrap(),
        "no-store"
    );
    answer.json()
}

fn today(dashboard: &Value) -> &Value {
    dashboard["days"].as_array().unwrap().last().unwrap()
}

/// Runs an update of one analysis: `set` with its id as `$1`.
async fn edit(pool: &PgPool, id: i64, set: &'static str) {
    let updated = sqlx::query(set).bind(id).execute(pool).await.unwrap();
    assert_eq!(updated.rows_affected(), 1);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn the_dashboard_is_an_unknown_route_to_anyone_else(pool: PgPool) {
    let app = app(pool.clone());
    let lena = user(&pool, 2001, "lena-okafor").await;
    hidden(&app, "/api/admin/dashboard", None).await;
    hidden(&app, "/api/admin/dashboard", Some(&lena)).await;
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn the_dashboard_of_a_new_site_is_all_zeros(pool: PgPool) {
    let app = app(pool.clone());
    let admin = admin(&pool).await;
    let page = dashboard(&app, &admin).await;
    assert_eq!(
        page["alerts"],
        json!({ "stuck": null, "failing": null, "limitReachedAt": null })
    );
    assert_eq!(
        page["line"],
        json!({ "building": 0, "queued": 0, "oldestMs": null })
    );
    assert_eq!(page["siteLimit"], 200);
    assert_eq!(page["active"], 1);
    assert_eq!(page["signedUp"], 1);
    assert_eq!(page["latest"], json!([]));
    assert_eq!(page["storage"]["cities"], 0);
    assert_eq!(page["storage"]["averageBytes"], Value::Null);
    assert_eq!(page["storage"]["volumeBytes"], Value::Null);
    assert!(page["storage"]["databaseBytes"].as_i64().unwrap() > 0);
    let days = page["days"].as_array().unwrap();
    assert_eq!(days.len(), 30);
    for day in days {
        assert_eq!(day["launched"], 0);
        assert_eq!(
            day["failures"],
            json!({ "tooLarge": 0, "timeout": 0, "github": 0, "internal": 0 })
        );
    }
    let at = page["at"].as_str().unwrap();
    assert!(at.starts_with(today(&page)["day"].as_str().unwrap()));
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn the_dashboard_counts_each_day_from_midnight_utc(pool: PgPool) {
    let app = app(pool.clone());
    let admin = admin(&pool).await;
    let lena = user(&pool, 2001, "lena-okafor").await;
    let big = launched(&pool, &lena, "big", "done", 5, 0.0).await;
    launched(&pool, &lena, "small", "done", 1, 0.0).await;
    launched(&pool, &lena, "gone", "cancelled", 0, 0.0).await;
    for (repo, error) in [
        ("a", "too_many_files"),
        ("b", "analysis_timeout"),
        ("c", "github_unavailable"),
        ("d", "a_code_from_later"),
    ] {
        let id = launched(&pool, &lena, repo, "failed", 0, 0.0).await;
        sqlx::query("UPDATE analyses SET error = $2 WHERE id = $1")
            .bind(id)
            .bind(error)
            .execute(&pool)
            .await
            .unwrap();
    }
    // A free retry costs its launcher nothing, but counts for the site.
    edit(
        &pool,
        big,
        "UPDATE analyses SET charged = false WHERE id = $1",
    )
    .await;
    // The last moment of yesterday, the first of the 30 days, and the one
    // before it.
    let yesterday = launched(&pool, &lena, "yesterday", "done", 2, 0.0).await;
    edit(
        &pool,
        yesterday,
        "UPDATE analyses SET queued_at = date_trunc('day', now(), 'UTC') - interval '1 second'
         WHERE id = $1",
    )
    .await;
    let first = launched(&pool, &lena, "first", "done", 3, 0.0).await;
    edit(
        &pool,
        first,
        "UPDATE analyses SET queued_at = date_trunc('day', now(), 'UTC') - interval '696 hours'
         WHERE id = $1",
    )
    .await;
    let before = launched(&pool, &lena, "before", "done", 4, 0.0).await;
    edit(
        &pool,
        before,
        "UPDATE analyses SET queued_at = date_trunc('day', now(), 'UTC')
            - interval '696 hours 1 second'
         WHERE id = $1",
    )
    .await;

    let page = dashboard(&app, &admin).await;
    let mut now = today(&page).clone();
    now.as_object_mut().unwrap().remove("day");
    assert_eq!(
        now,
        json!({
            "units": 6,
            "launched": 7,
            "ended": 6,
            "cpuMs": 9000,
            "failures": { "tooLarge": 1, "timeout": 1, "github": 1, "internal": 1 },
        })
    );
    let units: Vec<i64> = page["days"]
        .as_array()
        .unwrap()
        .iter()
        .map(|day| day["units"].as_i64().unwrap())
        .collect();
    assert_eq!(units[0], 3);
    assert_eq!(units[28], 2);
    assert_eq!(units.iter().sum::<i64>(), 11);

    // What an account launched stays once it is gone.
    assert!(users::delete(&pool, lena.id).await.is_ok());
    let after = dashboard(&app, &admin).await;
    assert_eq!(after["days"], page["days"]);
    assert_eq!(after["active"], 1);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn the_dashboard_counts_the_visitors_of_today(pool: PgPool) {
    let app = app(pool.clone());
    let admin = admin(&pool).await;
    let old = user(&pool, 2001, "lena-okafor").await;
    let gone = user(&pool, 2002, "noah-lind").await;
    sqlx::query("UPDATE users SET created_at = now() - interval '9 days' WHERE id = ANY($1)")
        .bind([old.id, gone.id])
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "UPDATE users SET last_seen_at = date_trunc('day', now(), 'UTC') - interval '1 second'
         WHERE id = $1",
    )
    .bind(gone.id)
    .execute(&pool)
    .await
    .unwrap();
    let page = dashboard(&app, &admin).await;
    assert_eq!(page["active"], 2);
    assert_eq!(page["signedUp"], 1);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn the_dashboard_lists_the_latest_analyses(pool: PgPool) {
    let app = app(pool.clone());
    let admin = admin(&pool).await;
    for (repo, hours) in [("e", 5.0), ("d", 4.0), ("a", 1.0), ("c", 3.0), ("b", 2.0)] {
        launched(&pool, &admin, repo, "done", 1, hours).await;
    }
    let page = dashboard(&app, &admin).await;
    let repos: Vec<&str> = page["latest"]
        .as_array()
        .unwrap()
        .iter()
        .map(|analysis| analysis["repo"].as_str().unwrap())
        .collect();
    assert_eq!(repos, ["acme/a", "acme/b", "acme/c", "acme/d"]);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_line_that_moves_is_not_stuck(pool: PgPool) {
    let app = app(pool.clone());
    let admin = admin(&pool).await;
    // Waiting for long, but another analysis started a moment ago.
    let waiting = launched(&pool, &admin, "waiting", "queued", 1, 0.5).await;
    let running = launched(&pool, &admin, "running", "building", 1, 0.6).await;
    edit(
        &pool,
        running,
        "UPDATE analyses SET started_at = now() - interval '9 minutes' WHERE id = $1",
    )
    .await;
    let page = dashboard(&app, &admin).await;
    assert_eq!(page["alerts"]["stuck"], Value::Null);
    assert_eq!(page["line"]["building"], 1);
    assert_eq!(page["line"]["queued"], 1);
    let oldest = page["line"]["oldestMs"].as_i64().unwrap();
    assert!((1_800_000..1_860_000).contains(&oldest), "{oldest}");

    edit(
        &pool,
        running,
        "UPDATE analyses SET started_at = now() - interval '11 minutes' WHERE id = $1",
    )
    .await;
    let stuck = dashboard(&app, &admin).await["alerts"]["stuck"].clone();
    assert_eq!(stuck["by"], "waiting");
    assert_eq!(stuck["id"], waiting);
    assert_eq!(stuck["repo"], "acme/waiting");
    // Since the last start, not since it was queued.
    let for_ms = stuck["forMs"].as_i64().unwrap();
    assert!((660_000..720_000).contains(&for_ms), "{for_ms}");
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_first_analysis_nothing_takes_is_stuck(pool: PgPool) {
    let app = app(pool.clone());
    let admin = admin(&pool).await;
    let id = launched(&pool, &admin, "one", "queued", 1, 9.0 / 60.0).await;
    let page = dashboard(&app, &admin).await;
    assert_eq!(page["alerts"]["stuck"], Value::Null);
    edit(
        &pool,
        id,
        "UPDATE analyses SET queued_at = now() - interval '11 minutes' WHERE id = $1",
    )
    .await;
    let page = dashboard(&app, &admin).await;
    assert_eq!(page["alerts"]["stuck"]["by"], "waiting");
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_build_that_stopped_answering_is_stuck(pool: PgPool) {
    let app = app(pool.clone());
    let admin = admin(&pool).await;
    let id = launched(&pool, &admin, "silent", "building", 1, 0.1).await;
    edit(
        &pool,
        id,
        "UPDATE analyses SET heartbeat_at = now() - interval '110 seconds' WHERE id = $1",
    )
    .await;
    let page = dashboard(&app, &admin).await;
    assert_eq!(page["alerts"]["stuck"], Value::Null);
    edit(
        &pool,
        id,
        "UPDATE analyses SET heartbeat_at = now() - interval '3 minutes' WHERE id = $1",
    )
    .await;
    let stuck = dashboard(&app, &admin).await["alerts"]["stuck"].clone();
    assert_eq!(stuck["by"], "silent");
    assert_eq!(stuck["id"], id);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn too_many_failures_among_the_last_fifty_alert(pool: PgPool) {
    let app = app(pool.clone());
    let admin = admin(&pool).await;
    // Older than the last 50, then older than a week: neither counts.
    for index in 0..10 {
        launched(&pool, &admin, &format!("old{index}"), "failed", 0, 100.0).await;
        launched(&pool, &admin, &format!("older{index}"), "failed", 0, 200.0).await;
    }
    for index in 0..45 {
        launched(&pool, &admin, &format!("done{index}"), "done", 1, 2.0).await;
    }
    for index in 0..5 {
        launched(&pool, &admin, &format!("failed{index}"), "failed", 0, 1.0).await;
    }
    // Not over yet, or cancelled: no part of the rate.
    launched(&pool, &admin, "building", "building", 1, 0.1).await;
    launched(&pool, &admin, "cancelled", "cancelled", 0, 0.1).await;
    let page = dashboard(&app, &admin).await;
    assert_eq!(page["alerts"]["failing"], Value::Null);

    launched(&pool, &admin, "sixth", "failed", 0, 0.5).await;
    let page = dashboard(&app, &admin).await;
    assert_eq!(
        page["alerts"]["failing"],
        json!({
            "failures": { "tooLarge": 6, "timeout": 0, "github": 0, "internal": 0 },
            "of": 50,
        })
    );
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn the_cap_is_reached_by_the_launch_that_fills_it(pool: PgPool) {
    let app = app(pool.clone());
    let admin = admin(&pool).await;
    let mut settings = defaults();
    settings["userQuota"] = json!(3);
    settings["siteLimit"] = json!(6);
    let saved = put(&app, "/api/admin/settings", Some(&admin), &settings).await;
    assert_eq!(saved.status, StatusCode::OK);
    // Midnight and the seconds after: early, whatever the time of the test.
    for (repo, cost, at) in [
        (
            "one",
            3,
            "UPDATE analyses SET queued_at = date_trunc('day', now(), 'UTC') WHERE id = $1",
        ),
        (
            "two",
            2,
            "UPDATE analyses SET queued_at = date_trunc('day', now(), 'UTC')
                + interval '1 second' WHERE id = $1",
        ),
    ] {
        let id = launched(&pool, &admin, repo, "done", cost, 0.0).await;
        edit(&pool, id, at).await;
    }
    let page = dashboard(&app, &admin).await;
    assert_eq!(page["siteLimit"], 6);
    assert_eq!(page["alerts"]["limitReachedAt"], Value::Null);

    let third = launched(&pool, &admin, "three", "done", 1, 0.0).await;
    edit(
        &pool,
        third,
        "UPDATE analyses SET queued_at = date_trunc('day', now(), 'UTC') + interval '2 seconds'
         WHERE id = $1",
    )
    .await;
    let page = dashboard(&app, &admin).await;
    let at = page["alerts"]["limitReachedAt"].as_str().unwrap();
    assert!(at.ends_with("T00:00:02Z"), "{at}");

    // From six in the evening, a full cap is no news. The day is dated whole,
    // whatever the time of the test.
    edit(
        &pool,
        third,
        "UPDATE analyses SET queued_at = date_trunc('day', now(), 'UTC')
            + interval '17 hours 59 minutes 59 seconds' WHERE id = $1",
    )
    .await;
    let page = dashboard(&app, &admin).await;
    let at = page["alerts"]["limitReachedAt"].as_str().unwrap();
    assert!(at.ends_with("T17:59:59Z"), "{at}");
    edit(
        &pool,
        third,
        "UPDATE analyses SET queued_at = date_trunc('day', now(), 'UTC') + interval '18 hours'
         WHERE id = $1",
    )
    .await;
    let page = dashboard(&app, &admin).await;
    assert_eq!(page["alerts"]["limitReachedAt"], Value::Null);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn the_dashboard_weighs_what_is_stored(pool: PgPool) {
    let app = app_on_volume(pool.clone(), vec![ADMIN_GITHUB_ID], Some(5_000));
    let admin = admin(&pool).await;
    for repo in ["one", "two"] {
        launched(&pool, &admin, repo, "done", 1, 0.0).await;
    }
    // Two commits of one, the second with a preview of 100 bytes; one of two.
    sqlx::query(
        "INSERT INTO results (repo_id, sha, analyzer_version, format_version, body, raw_size,
                              stored_size, preview, committed_at, requested_at)
         SELECT repos.id, repeat(stored.digit, 40), '1', 1, '', 0, stored.size,
                decode(repeat('00', stored.preview), 'hex'), now(), now()
         FROM (VALUES ('one', 'a', 1000, NULL), ('one', 'b', 2000, 100), ('two', 'a', 900, NULL))
             AS stored (name, digit, size, preview)
         JOIN repos ON repos.name = stored.name",
    )
    .execute(&pool)
    .await
    .unwrap();
    let storage = dashboard(&app, &admin).await["storage"].clone();
    assert_eq!(storage["cities"], 2);
    assert_eq!(storage["averageBytes"], 2_000);
    assert_eq!(storage["volumeBytes"], 5_000);
}
