//! The views of the cities, and the admin's stored cities
//! (`/api/admin/cities`), against a real Postgres and a fake GitHub.

// Test helpers are not `#[test]` functions, so clippy.toml does not cover them.
#![allow(clippy::unwrap_used)]

#[path = "support/fake_github.rs"]
mod fake_github;

use std::net::SocketAddr;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::body::{Body, Bytes};
use axum::extract::connect_info::MockConnectInfo;
use axum::http::{HeaderMap, HeaderName, Request, StatusCode, header};
use fake_github::{FakeGithub, Reply, SHA};
use http_body_util::BodyExt;
use model::AnalysisResult;
use serde_json::{Value, json};
use server::auth::Auth;
use server::auth::cookies;
use server::auth::secret::RandomToken;
use server::github::Descriptions;
use server::http::limits::Limits;
use server::http::{AppState, router};
use server::queue::{Queue, QueueConfig};
use server::rate_limit::ClientIp;
use server::store::results::{Dates, encode, save};
use server::store::users::{self, Identity};
use server::views::Views;
use sqlx::PgPool;
use tower::ServiceExt;

const ORIGIN: &str = "http://localhost:8080";
const ADMIN_GITHUB_ID: i64 = 1001;
const CURRENT: &str = analyzer::ANALYZER_VERSION;

fn sha(n: u8) -> String {
    format!("{n:02x}").repeat(20)
}

/// The queue is never started: what is queued stays queued.
fn app(pool: &PgPool, github: &FakeGithub) -> Router {
    app_with(pool, github, ClientIp::Connection)
}

/// The site, reading the client's address from `client_ip`.
fn app_with(pool: &PgPool, github: &FakeGithub, client_ip: ClientIp) -> Router {
    let queue = Queue::new(pool.clone(), github.client(None), QueueConfig::default());
    let auth = Arc::new(Auth::new(ORIGIN.into(), None).with_admins(vec![ADMIN_GITHUB_ID]));
    let web_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/web");
    router(
        AppState {
            pool: pool.clone(),
            auth,
            queue,
            descriptions: Descriptions::new(github.client(None)),
            limits: Limits::new(client_ip),
            views: Views::default(),
            database_volume: None,
        },
        &web_dir,
    )
    .layer(MockConnectInfo(SocketAddr::from(([127, 0, 0, 1], 40_000))))
}

/// A GitHub that knows `acme/harbor`, at [`SHA`].
async fn github() -> FakeGithub {
    let github = FakeGithub::start().await;
    github.on(
        "/repos/acme/harbor",
        [Reply::Json(
            200,
            r#"{"full_name":"acme/harbor","private":false,"default_branch":"main"}"#.to_owned(),
        )],
    );
    github.on(
        "/repos/acme/harbor/commits",
        [Reply::Json(
            200,
            format!(
                r#"[{{"sha":"{SHA}","commit":{{"committer":{{"date":"2026-11-20T09:15:00Z"}}}}}}]"#
            ),
        )],
    );
    github
}

fn result(repo: &str, sha: &str, analyzer_version: &str) -> AnalysisResult {
    let mut result: AnalysisResult = serde_json::from_str(include_str!(
        "../../../web/src/data/generated/sample-result.json"
    ))
    .unwrap();
    let (owner, name) = repo.split_once('/').unwrap();
    owner.clone_into(&mut result.repo.owner);
    name.clone_into(&mut result.repo.name);
    sha.clone_into(&mut result.sha);
    analyzer_version.clone_into(&mut result.analyzer_version);
    result
}

/// Stores the city of `repo` at `sha`, asked for `minutes_ago`.
async fn store(pool: &PgPool, repo: &str, sha: &str, minutes_ago: i64) {
    let requested_at = sqlx::query_scalar::<_, String>(
        r#"SELECT to_char((now() - $1 * interval '1 minute') AT TIME ZONE 'UTC',
                          'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')"#,
    )
    .bind(minutes_ago)
    .fetch_one(pool)
    .await
    .unwrap();
    save(
        pool,
        &encode(&result(repo, sha, CURRENT)).unwrap(),
        Dates {
            committed_at: None,
            requested_at: Some(&requested_at),
        },
    )
    .await
    .unwrap();
}

/// `views` views of `repo`, `days_ago`.
async fn viewed(pool: &PgPool, repo: &str, views: i32, days_ago: i32) {
    let (owner, name) = repo.split_once('/').unwrap();
    sqlx::query(
        r#"
        INSERT INTO repo_views (repo_id, day, views)
        SELECT id, (now() AT TIME ZONE 'UTC')::date - $3, $4 FROM repos
        WHERE owner = $1 AND name = $2
        "#,
    )
    .bind(owner)
    .bind(name)
    .bind(days_ago)
    .bind(views)
    .execute(pool)
    .await
    .unwrap();
}

struct User {
    id: i64,
    cookie: String,
}

async fn user(pool: &PgPool, github_id: i64, login: &str) -> User {
    let token = RandomToken::generate().unwrap();
    let identity = Identity {
        github_id,
        login: login.to_owned(),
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

async fn send(app: &Router, request: Request<Body>) -> Answer {
    let response = app.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let headers = response.headers().clone();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    Answer {
        status,
        headers,
        bytes,
    }
}

async fn get(app: &Router, uri: &str, user: Option<&User>) -> Answer {
    let mut request = Request::get(uri);
    if let Some(user) = user {
        request = request.header(header::COOKIE, &user.cookie);
    }
    send(app, request.body(Body::empty()).unwrap()).await
}

async fn write(app: &Router, method: &str, uri: &str, user: Option<&User>, body: &Value) -> Answer {
    let mut request = Request::builder()
        .method(method)
        .uri(uri)
        .header(header::ORIGIN, ORIGIN)
        .header(header::CONTENT_TYPE, "application/json");
    if let Some(user) = user {
        request = request.header(header::COOKIE, &user.cookie);
    }
    send(app, request.body(Body::from(body.to_string())).unwrap()).await
}

async fn post(app: &Router, uri: &str, user: Option<&User>, body: &Value) -> Answer {
    write(app, "POST", uri, user, body).await
}

async fn put(app: &Router, uri: &str, user: Option<&User>, body: &Value) -> Answer {
    write(app, "PUT", uri, user, body).await
}

/// Opens the city at `uri` as a browser named `agent`.
async fn open(app: &Router, uri: &str, agent: &str) -> StatusCode {
    open_as(app, uri, agent, "203.0.113.7", None).await.status
}

/// Opens the city at `uri` as a browser named `agent` at `address`, with the
/// tag of a city it holds already, if any.
async fn open_as(
    app: &Router,
    uri: &str,
    agent: &str,
    address: &str,
    etag: Option<&str>,
) -> Answer {
    let mut request = Request::get(uri)
        .header(header::USER_AGENT, agent)
        .header(header::ACCEPT_ENCODING, "br")
        .header("x-real-ip", address);
    if let Some(etag) = etag {
        request = request.header(header::IF_NONE_MATCH, etag);
    }
    send(app, request.body(Body::empty()).unwrap()).await
}

/// The views of `repo` once its counts written aside make `views`, or after
/// three seconds.
async fn settled(pool: &PgPool, repo: &str, views: i64) -> (i64, bool) {
    for _ in 0..60 {
        let now = views_of(pool, repo).await;
        if now.0 == views {
            return now;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    views_of(pool, repo).await
}

/// The views of `repo` per day, and when it was last opened.
async fn views_of(pool: &PgPool, repo: &str) -> (i64, bool) {
    let (owner, name) = repo.split_once('/').unwrap();
    sqlx::query_as(
        r#"
        SELECT COALESCE((SELECT sum(views) FROM repo_views WHERE repo_id = repos.id), 0)::bigint,
               last_viewed_at IS NOT NULL
        FROM repos WHERE owner = $1 AND name = $2
        "#,
    )
    .bind(owner)
    .bind(name)
    .fetch_one(pool)
    .await
    .unwrap()
}

/// The actions, targets, before, after and details of the city lines.
async fn city_lines(
    pool: &PgPool,
) -> Vec<(
    String,
    String,
    Option<String>,
    Option<String>,
    Option<String>,
)> {
    sqlx::query_as(
        r#"
        SELECT action, target, before, after, detail FROM audit_log
        WHERE action LIKE '%city%' OR action LIKE 'featured%'
        ORDER BY id
        "#,
    )
    .fetch_all(pool)
    .await
    .unwrap()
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
async fn a_visitor_counts_once_a_day(pool: PgPool) {
    let github = github().await;
    let app = app_with(
        &pool,
        &github,
        ClientIp::Header(HeaderName::from_static("x-real-ip")),
    );
    store(&pool, "acme/harbor", &sha(1), 10).await;
    store(&pool, "acme/harbor", &sha(2), 5).await;
    const HOME: &str = "203.0.113.7";

    let first = open_as(&app, "/api/cities/acme/harbor", "Firefox", HOME, None).await;
    assert_eq!(first.status, StatusCode::OK);
    let again = open_as(&app, "/api/cities/Acme/Harbor", "Firefox", HOME, None).await;
    assert_eq!(again.status, StatusCode::OK);
    let at = format!("/api/cities/acme/harbor/at/{}", sha(1));
    let frozen = open_as(&app, &at, "Firefox", HOME, None).await;
    assert_eq!(frozen.status, StatusCode::OK);
    assert_eq!(settled(&pool, "acme/harbor", 1).await, (1, true));

    // Another browser on the same address is another visitor.
    let safari = open_as(&app, &at, "Safari", HOME, None).await;
    assert_eq!(safari.status, StatusCode::OK);
    assert_eq!(settled(&pool, "acme/harbor", 2).await, (2, true));

    // A city the browser holds already counts too.
    let etag = first.headers.get(header::ETAG).unwrap().to_str().unwrap();
    let held = open_as(&app, "/api/cities/acme/harbor", "Chrome", HOME, Some(etag)).await;
    assert_eq!(held.status, StatusCode::NOT_MODIFIED);
    assert_eq!(settled(&pool, "acme/harbor", 3).await, (3, true));

    // Another address is another visitor.
    let office = open_as(
        &app,
        "/api/cities/acme/harbor",
        "Firefox",
        "203.0.113.8",
        None,
    )
    .await;
    assert_eq!(office.status, StatusCode::OK);
    assert_eq!(settled(&pool, "acme/harbor", 4).await, (4, true));

    // Nothing to open, nothing to count.
    assert_eq!(
        open(&app, "/api/cities/acme/quay", "Opera").await,
        StatusCode::NOT_FOUND
    );
    let gone = format!("/api/cities/acme/harbor/at/{}", sha(9));
    assert_eq!(open(&app, &gone, "Opera").await, StatusCode::NOT_FOUND);
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(views_of(&pool, "acme/harbor").await, (4, true));

    // Nothing of the visitor is written.
    let columns: Vec<String> = sqlx::query_scalar(
        "SELECT column_name::text FROM information_schema.columns WHERE table_name = 'repo_views' ORDER BY 1",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(columns, ["day", "repo_id", "views"]);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn counting_a_view_never_holds_the_city_back(pool: PgPool) {
    let github = github().await;
    let app = app(&pool, &github);
    store(&pool, "acme/harbor", &sha(1), 10).await;

    // The views can't be written for now.
    let mut blocker = pool.begin().await.unwrap();
    sqlx::query("LOCK TABLE repo_views IN ACCESS EXCLUSIVE MODE")
        .execute(&mut *blocker)
        .await
        .unwrap();
    let opened = tokio::time::timeout(
        Duration::from_secs(2),
        open(&app, "/api/cities/acme/harbor", "Firefox"),
    )
    .await;
    assert_eq!(opened.unwrap(), StatusCode::OK);
    blocker.rollback().await.unwrap();
    // Counted once the table is free again.
    assert_eq!(settled(&pool, "acme/harbor", 1).await.0, 1);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn views_past_30_days_go_as_new_ones_come(pool: PgPool) {
    let github = github().await;
    let app = app(&pool, &github);
    store(&pool, "acme/harbor", &sha(1), 10).await;
    viewed(&pool, "acme/harbor", 7, 30).await;
    viewed(&pool, "acme/harbor", 5, 29).await;

    open(&app, "/api/cities/acme/harbor", "Firefox").await;
    settled(&pool, "acme/harbor", 6).await;
    let days: Vec<i32> = sqlx::query_scalar(
        "SELECT ((now() AT TIME ZONE 'UTC')::date - day)::int FROM repo_views ORDER BY day",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(days, [29, 0]);
}

const CITY_ROUTES: [&str; 3] = [
    "/api/admin/cities",
    "/api/admin/cities/featured",
    "/api/admin/cities?shown=nope",
];

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn the_cities_are_an_unknown_route_to_anyone_else(pool: PgPool) {
    let github = github().await;
    let app = app(&pool, &github);
    store(&pool, "acme/harbor", &sha(1), 10).await;
    let someone = user(&pool, 2002, "someone").await;
    let unknown = get(&app, "/api/no-such-route", Some(&someone)).await;
    for uri in CITY_ROUTES {
        for who in [None, Some(&someone)] {
            let answer = get(&app, uri, who).await;
            assert_eq!(answer.status, StatusCode::NOT_FOUND, "{uri}");
            assert_eq!(answer.bytes, unknown.bytes, "{uri}");
        }
    }
    for (method, uri, body) in [
        (
            "PUT",
            "/api/admin/cities/featured",
            json!({ "order": ["acme/harbor"] }),
        ),
        (
            "PUT",
            "/api/admin/cities/acme/harbor/hidden",
            json!({ "hidden": true }),
        ),
        (
            "POST",
            "/api/admin/cities/acme/harbor/purge",
            json!({ "confirm": "acme/harbor" }),
        ),
        ("POST", "/api/admin/cities/acme/harbor/rebuild", json!({})),
    ] {
        let answer = write(&app, method, uri, Some(&someone), &body).await;
        assert_eq!(answer.status, StatusCode::NOT_FOUND, "{uri}");
        assert_eq!(answer.bytes, unknown.bytes, "{uri}");
        assert!(answer.headers.get(header::ALLOW).is_none());
    }
    assert_eq!(views_of(&pool, "acme/harbor").await, (0, false));
    assert!(city_lines(&pool).await.is_empty());
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn the_list_puts_the_most_viewed_first_and_filters(pool: PgPool) {
    let github = github().await;
    let app = app(&pool, &github);
    let admin = admin(&pool).await;
    store(&pool, "acme/harbor", &sha(1), 30).await;
    store(&pool, "acme/harbor", &sha(2), 20).await;
    store(&pool, "acme/quay", &sha(3), 10).await;
    store(&pool, "beta/dock", &sha(4), 10).await;
    viewed(&pool, "acme/quay", 4, 0).await;
    viewed(&pool, "acme/quay", 3, 29).await;
    // Past the 30 days: not counted.
    viewed(&pool, "acme/quay", 100, 30).await;
    viewed(&pool, "beta/dock", 5, 1).await;
    // A repository with analyses but no city is no city.
    sqlx::query("INSERT INTO repos (owner, name) VALUES ('acme', 'empty')")
        .execute(&pool)
        .await
        .unwrap();

    let page = get(&app, "/api/admin/cities", Some(&admin)).await;
    assert_eq!(page.status, StatusCode::OK);
    assert_eq!(page.headers.get(header::CACHE_CONTROL).unwrap(), "no-store");
    let page = page.json();
    assert_eq!(repos(&page), ["acme/quay", "beta/dock", "acme/harbor"]);
    assert_eq!(page["total"], 3);
    assert_eq!(page["stored"], 3);
    assert_eq!(page["pageSize"], 25);
    let quay = &page["cities"][0];
    assert_eq!(quay["views"], 7);
    assert_eq!(quay["hidden"], false);
    assert_eq!(quay["featuredRank"], Value::Null);
    let harbor = &page["cities"][2];
    let shas: Vec<&str> = harbor["commits"]
        .as_array()
        .unwrap()
        .iter()
        .map(|commit| commit["sha"].as_str().unwrap())
        .collect();
    assert_eq!(shas, [sha(2), sha(1)]);
    let sizes: i64 = harbor["commits"]
        .as_array()
        .unwrap()
        .iter()
        .map(|commit| commit["bytes"].as_i64().unwrap())
        .sum();
    assert_eq!(harbor["bytes"].as_i64().unwrap(), sizes);
    let all: i64 = page["cities"]
        .as_array()
        .unwrap()
        .iter()
        .map(|city| city["bytes"].as_i64().unwrap())
        .sum();
    assert_eq!(page["storedBytes"].as_i64().unwrap(), all);

    let found = get(&app, "/api/admin/cities?search=ACME/", Some(&admin))
        .await
        .json();
    assert_eq!(repos(&found), ["acme/quay", "acme/harbor"]);
    assert_eq!(found["total"], 2);
    assert_eq!(found["stored"], 3);

    put(
        &app,
        "/api/admin/cities/acme/harbor/hidden",
        Some(&admin),
        &json!({ "hidden": true }),
    )
    .await;
    put(
        &app,
        "/api/admin/cities/featured",
        Some(&admin),
        &json!({ "order": ["beta/dock"] }),
    )
    .await;
    let hidden = get(&app, "/api/admin/cities?shown=hidden", Some(&admin))
        .await
        .json();
    assert_eq!(repos(&hidden), ["acme/harbor"]);
    let featured = get(
        &app,
        "/api/admin/cities?shown=featured&search=dock",
        Some(&admin),
    )
    .await
    .json();
    assert_eq!(repos(&featured), ["beta/dock"]);
    assert_eq!(featured["cities"][0]["featuredRank"], 1);
    let none = get(
        &app,
        "/api/admin/cities?shown=featured&search=quay",
        Some(&admin),
    )
    .await
    .json();
    assert_eq!(none["total"], 0);
    assert_eq!(none["page"], 1);

    for uri in [
        "/api/admin/cities?shown=starred",
        "/api/admin/cities?page=0",
    ] {
        assert_eq!(
            get(&app, uri, Some(&admin)).await.status,
            StatusCode::BAD_REQUEST,
            "{uri}"
        );
    }

    let me = get(&app, "/api/admin/me", Some(&admin)).await.json();
    assert_eq!(me["cities"], 3);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn the_list_pages_through_each_city_once(pool: PgPool) {
    let github = github().await;
    let app = app(&pool, &github);
    let admin = admin(&pool).await;
    for n in 0..30u8 {
        store(&pool, &format!("acme/city{n:02}"), &sha(n), 10).await;
    }
    let first = get(&app, "/api/admin/cities", Some(&admin)).await.json();
    let second = get(&app, "/api/admin/cities?page=2", Some(&admin))
        .await
        .json();
    let past = get(&app, "/api/admin/cities?page=9", Some(&admin))
        .await
        .json();
    assert_eq!(first["total"], 30);
    assert_eq!(repos(&first).len(), 25);
    assert_eq!(repos(&second).len(), 5);
    assert_eq!(past["page"], 2);
    let mut all: Vec<&str> = repos(&first);
    all.extend(repos(&second));
    all.sort_unstable();
    all.dedup();
    assert_eq!(all.len(), 30);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn featured_cities_keep_their_order(pool: PgPool) {
    let github = github().await;
    let app = app(&pool, &github);
    let admin = admin(&pool).await;
    for repo in ["acme/harbor", "acme/quay", "beta/dock"] {
        store(&pool, repo, &sha(1), 10).await;
    }
    let featured = |order: Value| {
        let app = app.clone();
        let admin = &admin;
        async move {
            put(
                &app,
                "/api/admin/cities/featured",
                Some(admin),
                &json!({ "order": order }),
            )
            .await
        }
    };

    let answer = featured(json!(["acme/harbor", "Beta/Dock"])).await;
    assert_eq!(answer.status, StatusCode::OK);
    assert_eq!(
        answer.json()["featured"],
        json!(["acme/harbor", "beta/dock"])
    );
    let answer = featured(json!(["beta/dock", "acme/harbor", "acme/quay"])).await;
    assert_eq!(
        answer.json()["featured"],
        json!(["beta/dock", "acme/harbor", "acme/quay"])
    );
    let answer = featured(json!(["beta/dock", "acme/quay"])).await;
    assert_eq!(answer.json()["featured"], json!(["beta/dock", "acme/quay"]));
    let read = get(&app, "/api/admin/cities/featured", Some(&admin)).await;
    assert_eq!(read.json()["featured"], json!(["beta/dock", "acme/quay"]));

    // Refused whole: a name twice, a name that is no repository, a city
    // that is not stored.
    for (order, status) in [
        (json!(["acme/quay", "ACME/quay"]), StatusCode::BAD_REQUEST),
        (json!(["not a repo"]), StatusCode::BAD_REQUEST),
        (json!(["acme/quay", "acme/nowhere"]), StatusCode::NOT_FOUND),
    ] {
        assert_eq!(featured(order).await.status, status);
    }
    let read = get(&app, "/api/admin/cities/featured", Some(&admin)).await;
    assert_eq!(read.json()["featured"], json!(["beta/dock", "acme/quay"]));

    let lines = city_lines(&pool).await;
    let summary: Vec<(&str, &str)> = lines
        .iter()
        .map(|(action, target, ..)| (action.as_str(), target.as_str()))
        .collect();
    assert_eq!(
        summary,
        [
            ("city_featured", "acme/harbor"),
            ("city_featured", "beta/dock"),
            ("city_featured", "acme/quay"),
            ("featured_order_changed", "featured order"),
            ("city_unfeatured", "acme/harbor"),
        ]
    );
    assert_eq!(lines[2].3.as_deref(), Some("#3"));
    assert_eq!(lines[3].2.as_deref(), Some("acme/harbor, beta/dock"));
    assert_eq!(
        lines[3].3.as_deref(),
        Some("beta/dock, acme/harbor, acme/quay")
    );
    assert_eq!(lines[4].2.as_deref(), Some("#2"));
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn hiding_is_logged_when_it_changes(pool: PgPool) {
    let github = github().await;
    let app = app(&pool, &github);
    let admin = admin(&pool).await;
    store(&pool, "acme/harbor", &sha(1), 10).await;
    let hide = |hidden: bool| {
        let app = app.clone();
        let admin = &admin;
        async move {
            put(
                &app,
                "/api/admin/cities/acme/harbor/hidden",
                Some(admin),
                &json!({ "hidden": hidden }),
            )
            .await
        }
    };
    assert_eq!(hide(true).await.json()["hidden"], true);
    assert_eq!(hide(true).await.json()["hidden"], true);
    assert_eq!(hide(false).await.json()["hidden"], false);
    let lines = city_lines(&pool).await;
    let actions: Vec<&str> = lines.iter().map(|line| line.0.as_str()).collect();
    assert_eq!(actions, ["city_hidden", "city_shown"]);

    let missing = put(
        &app,
        "/api/admin/cities/acme/nowhere/hidden",
        Some(&admin),
        &json!({ "hidden": true }),
    )
    .await;
    assert_eq!(missing.status, StatusCode::NOT_FOUND);
    let wrong = put(
        &app,
        "/api/admin/cities/acme/harbor/hidden",
        Some(&admin),
        &json!({ "hidden": "yes" }),
    )
    .await;
    assert_eq!(wrong.status, StatusCode::BAD_REQUEST);
}

async fn results_of(pool: &PgPool, name: &str) -> Vec<String> {
    sqlx::query_scalar(
        "SELECT DISTINCT sha FROM results JOIN repos ON repos.id = repo_id WHERE name = $1 ORDER BY 1",
    )
    .bind(name)
    .fetch_all(pool)
    .await
    .unwrap()
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_purge_takes_a_commit_or_the_city_and_keeps_the_history(pool: PgPool) {
    let github = github().await;
    let app = app(&pool, &github);
    let admin = admin(&pool).await;
    store(&pool, "acme/harbor", &sha(1), 30).await;
    store(&pool, "acme/harbor", &sha(2), 20).await;
    store(&pool, "acme/quay", &sha(3), 10).await;
    store(&pool, "beta/dock", &sha(4), 10).await;
    viewed(&pool, "acme/harbor", 9, 0).await;
    put(
        &app,
        "/api/admin/cities/featured",
        Some(&admin),
        &json!({ "order": ["acme/harbor", "acme/quay", "beta/dock"] }),
    )
    .await;
    put(
        &app,
        "/api/admin/cities/acme/harbor/hidden",
        Some(&admin),
        &json!({ "hidden": true }),
    )
    .await;
    // An analysis of the repository: its history.
    sqlx::query(
        r#"INSERT INTO analyses (repo_id, sha, committed_at, analyzer_version, state, cost)
           SELECT id, $1, now(), '1', 'done', 1 FROM repos WHERE name = 'harbor'"#,
    )
    .bind(sha(1))
    .execute(&pool)
    .await
    .unwrap();
    let purge = |repo: &'static str, body: Value| {
        let app = app.clone();
        let admin = &admin;
        async move {
            post(
                &app,
                &format!("/api/admin/cities/{repo}/purge"),
                Some(admin),
                &body,
            )
            .await
        }
    };

    // The name must be typed again.
    let unconfirmed = purge("acme/harbor", json!({ "confirm": "acme/harbo" })).await;
    assert_eq!(unconfirmed.status, StatusCode::BAD_REQUEST);
    assert_eq!(unconfirmed.json()["code"], "not_confirmed");
    assert_eq!(results_of(&pool, "harbor").await, [sha(1), sha(2)]);

    // One commit of two.
    let commit = purge(
        "acme/harbor",
        json!({ "confirm": "Acme/Harbor", "commit": sha(1) }),
    )
    .await;
    assert_eq!(commit.status, StatusCode::OK);
    assert_eq!(commit.json()["whole"], false);
    assert!(commit.json()["bytes"].as_i64().unwrap() > 0);
    assert_eq!(results_of(&pool, "harbor").await, [sha(2)]);
    assert_eq!(views_of(&pool, "acme/harbor").await.0, 9);

    // A commit not stored, of a city that is: told apart from the city gone.
    let gone = purge(
        "acme/harbor",
        json!({ "confirm": "acme/harbor", "commit": sha(1) }),
    )
    .await;
    assert_eq!(gone.status, StatusCode::NOT_FOUND);
    assert_eq!(gone.json()["code"], "no_such_commit");

    // Its last commit: the whole city goes, but not its history.
    let last = purge(
        "acme/harbor",
        json!({ "confirm": "acme/harbor", "commit": sha(2) }),
    )
    .await;
    assert_eq!(last.status, StatusCode::OK);
    assert_eq!(last.json()["whole"], true);
    assert!(results_of(&pool, "harbor").await.is_empty());
    assert_eq!(views_of(&pool, "acme/harbor").await, (0, false));
    let analyses: i64 = sqlx::query_scalar("SELECT count(*) FROM analyses")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(analyses, 1);
    let (rank, hidden): (Option<i32>, bool) =
        sqlx::query_as("SELECT featured_rank, hidden FROM repos WHERE name = 'harbor'")
            .fetch_one(&pool)
            .await
            .unwrap();
    // Still hidden: rebuilt, it stays out of the gallery.
    assert_eq!((rank, hidden), (None, true));
    // The next featured ones move up.
    let read = get(&app, "/api/admin/cities/featured", Some(&admin)).await;
    assert_eq!(read.json()["featured"], json!(["acme/quay", "beta/dock"]));
    let list = get(&app, "/api/admin/cities", Some(&admin)).await.json();
    assert_eq!(list["stored"], 2);

    // The whole of another city.
    let whole = purge("acme/quay", json!({ "confirm": "acme/quay" })).await;
    assert_eq!(whole.json()["whole"], true);
    let read = get(&app, "/api/admin/cities/featured", Some(&admin)).await;
    assert_eq!(read.json()["featured"], json!(["beta/dock"]));
    let again = purge("acme/quay", json!({ "confirm": "acme/quay" })).await;
    assert_eq!(again.status, StatusCode::NOT_FOUND);
    assert_eq!(again.json()["code"], "no_such_city");

    let purged: Vec<(String, Option<String>)> = city_lines(&pool)
        .await
        .into_iter()
        .filter(|line| line.0 == "city_purged")
        .map(|line| (line.1, line.4))
        .collect();
    assert_eq!(purged.len(), 3);
    assert_eq!(purged[0].0, format!("acme/harbor · {}", &sha(1)[..7]));
    assert_eq!(purged[1].0, "acme/harbor");
    assert_eq!(purged[2].0, "acme/quay");
    assert!(purged[0].1.as_deref().unwrap().ends_with(" freed"));
}

async fn analyses(pool: &PgPool) -> Vec<(String, Option<i64>, bool, i32, String)> {
    sqlx::query_as("SELECT sha, requested_by, charged, cost, state FROM analyses ORDER BY id")
        .fetch_all(pool)
        .await
        .unwrap()
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_rebuild_costs_no_one_but_counts_for_the_site(pool: PgPool) {
    let github = github().await;
    let app = app(&pool, &github);
    let admin = admin(&pool).await;
    store(&pool, "acme/harbor", &sha(1), 10).await;

    // A city of an older format: listed, and rebuilt all the same.
    sqlx::query("UPDATE results SET format_version = format_version - 1")
        .execute(&pool)
        .await
        .unwrap();
    let queued = post(
        &app,
        "/api/admin/cities/acme/harbor/rebuild",
        Some(&admin),
        &json!({}),
    )
    .await;
    assert_eq!(queued.status, StatusCode::OK);
    let queued = queued.json();
    assert_eq!(queued["outcome"], "queued");
    assert_eq!(queued["sha"], SHA);
    assert!(queued["analysis"].as_i64().is_some());
    assert_eq!(
        analyses(&pool).await,
        [(SHA.to_owned(), None, false, 1, "queued".to_owned())]
    );
    // It counts in the site's cap.
    let site: i64 = sqlx::query_scalar(
        "SELECT COALESCE(sum(cost), 0)::bigint FROM analyses WHERE queued_at >= date_trunc('day', now(), 'UTC')",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(site, 1);

    let joined = post(
        &app,
        "/api/admin/cities/acme/harbor/rebuild",
        Some(&admin),
        &json!({}),
    )
    .await
    .json();
    assert_eq!(joined["outcome"], "joined");
    assert_eq!(joined["analysis"], queued["analysis"]);
    assert_eq!(analyses(&pool).await.len(), 1);

    // Built since: nothing to run.
    sqlx::query("UPDATE analyses SET state = 'done', finished_at = now()")
        .execute(&pool)
        .await
        .unwrap();
    store(&pool, "acme/harbor", SHA, 0).await;
    let stored = post(
        &app,
        "/api/admin/cities/acme/harbor/rebuild",
        Some(&admin),
        &json!({}),
    )
    .await
    .json();
    assert_eq!(stored["outcome"], "stored");
    assert_eq!(stored["analysis"], Value::Null);
    assert_eq!(analyses(&pool).await.len(), 1);

    let lines = city_lines(&pool).await;
    let rebuilt: Vec<(&str, Option<&str>, Option<&str>)> = lines
        .iter()
        .map(|line| (line.1.as_str(), line.3.as_deref(), line.4.as_deref()))
        .collect();
    let target = format!("acme/harbor · {}", &SHA[..7]);
    assert_eq!(
        rebuilt,
        [
            (target.as_str(), Some("Queued"), Some("at no cost")),
            // The analysis it joined still waits in line.
            (
                target.as_str(),
                Some("Queued"),
                Some("joined the analysis under way")
            ),
        ]
    );

    // Gone from GitHub: told apart from an unknown route.
    store(&pool, "acme/gone", &sha(5), 10).await;
    let gone = post(
        &app,
        "/api/admin/cities/acme/gone/rebuild",
        Some(&admin),
        &json!({}),
    )
    .await;
    assert_eq!(gone.status, StatusCode::CONFLICT);
    assert_eq!(gone.json()["code"], "repo_unavailable");

    // Only a stored city is rebuilt.
    let missing = post(
        &app,
        "/api/admin/cities/acme/quay/rebuild",
        Some(&admin),
        &json!({}),
    )
    .await;
    assert_eq!(missing.status, StatusCode::NOT_FOUND);
    // The user it was not launched for is untouched.
    let someone = user(&pool, 2002, "someone").await;
    let used: i64 = sqlx::query_scalar("SELECT count(*) FROM analyses WHERE requested_by = $1")
        .bind(someone.id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(used, 0);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn an_action_that_waited_for_a_purge_finds_no_city(pool: PgPool) {
    let github = github().await;
    let app = app(&pool, &github);
    let admin = admin(&pool).await;
    store(&pool, "acme/harbor", &sha(1), 10).await;

    // A purge under way: the repository's row locked, its results gone.
    let mut purge = pool.begin().await.unwrap();
    sqlx::query("SELECT id FROM repos WHERE name = 'harbor' FOR UPDATE")
        .execute(&mut *purge)
        .await
        .unwrap();
    sqlx::query("DELETE FROM results")
        .execute(&mut *purge)
        .await
        .unwrap();
    let hide = tokio::spawn({
        let app = app.clone();
        async move {
            put(
                &app,
                "/api/admin/cities/acme/harbor/hidden",
                Some(&admin),
                &json!({ "hidden": true }),
            )
            .await
            .status
        }
    });
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    purge.commit().await.unwrap();

    assert_eq!(hide.await.unwrap(), StatusCode::NOT_FOUND);
    let hidden: bool = sqlx::query_scalar("SELECT hidden FROM repos WHERE name = 'harbor'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(!hidden);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_change_from_another_site_is_refused(pool: PgPool) {
    let github = github().await;
    let app = app(&pool, &github);
    let admin = admin(&pool).await;
    store(&pool, "acme/harbor", &sha(1), 10).await;
    for (method, uri, body) in [
        (
            "PUT",
            "/api/admin/cities/featured",
            json!({ "order": ["acme/harbor"] }),
        ),
        (
            "PUT",
            "/api/admin/cities/acme/harbor/hidden",
            json!({ "hidden": true }),
        ),
        (
            "POST",
            "/api/admin/cities/acme/harbor/purge",
            json!({ "confirm": "acme/harbor" }),
        ),
        ("POST", "/api/admin/cities/acme/harbor/rebuild", json!({})),
    ] {
        let request = Request::builder()
            .method(method)
            .uri(uri)
            .header(header::ORIGIN, "https://elsewhere.example")
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::COOKIE, &admin.cookie)
            .body(Body::from(body.to_string()))
            .unwrap();
        let answer = send(&app, request).await;
        assert_eq!(answer.status, StatusCode::FORBIDDEN, "{uri}");
        assert_eq!(answer.json()["code"], "bad_origin", "{uri}");
    }
    assert_eq!(results_of(&pool, "harbor").await, [sha(1)]);
    assert!(city_lines(&pool).await.is_empty());
}
