//! Signing in with the GitHub App, sessions and the `Origin` check, against
//! a real Postgres and a local fake of GitHub.

// Test helpers are not `#[test]` functions, so clippy.toml does not cover them.
#![allow(clippy::unwrap_used)]

#[path = "support/fake_github.rs"]
mod fake_github;

use std::io::Write;
use std::net::SocketAddr;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::Router;
use axum::body::Body;
use axum::extract::connect_info::MockConnectInfo;
use axum::http::{HeaderMap, Method, Request, StatusCode, header};
use fake_github::{FakeGithub, Reply};
use http_body_util::BodyExt;
use model::AnalysisResult;
use reqwest::Url;
use server::auth::Auth;
use server::auth::cookies::{self, SignInAttempt};
use server::auth::oauth::{GithubApp, OauthClient, OauthEndpoints};
use server::auth::return_to::ReturnTo;
use server::auth::secret::RandomToken;
use server::github::{Descriptions, GithubClient};
use server::http::limits::Limits;
use server::http::{AppState, router};
use server::queue::{Queue, QueueConfig};
use server::rate_limit::ClientIp;
use server::store::results::{Dates, encode, save};
use server::store::users;
use server::views::Views;
use sqlx::PgPool;
use tower::ServiceExt;

const ORIGIN: &str = "http://localhost:8080";
const CLIENT_ID: &str = "Iv1.test";
const CLIENT_SECRET: &str = "app-secret-value";
const USER_TOKEN: &str = "ghu_user_token_value";
const TOKEN_PATH: &str = "/login/oauth/access_token";
const REVOKE_PATH: &str = "/applications/Iv1.test/token";

fn app(pool: PgPool, github: Option<&FakeGithub>) -> Router {
    let client = github.map(|github| {
        let app = GithubApp {
            client_id: CLIENT_ID.into(),
            client_secret: CLIENT_SECRET.into(),
        };
        let endpoints = OauthEndpoints {
            web: github.url.clone(),
            api: github.url.clone(),
        };
        OauthClient::new(app, endpoints).unwrap()
    });
    let auth = Arc::new(Auth::new(ORIGIN.into(), client));
    let web_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/web");
    // Never started: these routes do not queue anything.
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

/// GitHub when everything goes well, for the user `login`.
async fn github_for(login: &str) -> FakeGithub {
    let github = FakeGithub::start().await;
    github.on(
        TOKEN_PATH,
        [Reply::Json(
            200,
            format!(r#"{{"access_token":"{USER_TOKEN}","token_type":"bearer","scope":""}}"#),
        )],
    );
    github.on(
        "/user",
        [Reply::Json(
            200,
            format!(
                r#"{{"id":4242,"login":"{login}","avatar_url":"https://avatars.githubusercontent.com/u/4242?v=4","email":"hidden@example.com"}}"#
            ),
        )],
    );
    github.on(REVOKE_PATH, [Reply::text(204, "")]);
    github
}

struct Answer {
    status: StatusCode,
    headers: HeaderMap,
    body: String,
}

impl Answer {
    fn location(&self) -> &str {
        self.headers[header::LOCATION].to_str().unwrap()
    }

    /// The `Set-Cookie` header for this cookie, whole.
    fn set_cookie(&self, name: &str) -> Option<String> {
        self.headers
            .get_all(header::SET_COOKIE)
            .iter()
            .map(|value| value.to_str().unwrap().to_owned())
            .find(|cookie| cookie.starts_with(&format!("{name}=")))
    }

    /// The value this answer gives a cookie.
    fn cookie(&self, name: &str) -> Option<String> {
        let cookie = self.set_cookie(name)?;
        let value = cookie[name.len() + 1..].split(';').next().unwrap();
        Some(value.to_owned())
    }

    fn json(&self) -> serde_json::Value {
        serde_json::from_str(&self.body).unwrap()
    }
}

async fn send(app: &Router, request: Request<Body>) -> Answer {
    let response = app.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let headers = response.headers().clone();
    let body = response.into_body().collect().await.unwrap().to_bytes();
    Answer {
        status,
        headers,
        body: String::from_utf8(body.to_vec()).unwrap(),
    }
}

async fn get(app: &Router, uri: &str, cookie: Option<&str>) -> Answer {
    let mut request = Request::get(uri);
    if let Some(cookie) = cookie {
        request = request.header(header::COOKIE, cookie);
    }
    send(app, request.body(Body::empty()).unwrap()).await
}

async fn me(app: &Router, session: &str) -> Answer {
    get(
        app,
        "/api/me",
        Some(&format!("{}={session}", cookies::SESSION)),
    )
    .await
}

fn query(url: &str, name: &str) -> Option<String> {
    Url::parse(url)
        .unwrap()
        .query_pairs()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value.into_owned())
}

/// Starts a sign-in: GitHub's URL, and the short cookie.
async fn start(app: &Router, return_to: &str) -> (String, String) {
    let answer = get(
        app,
        &format!("/api/auth/github?return_to={return_to}"),
        None,
    )
    .await;
    assert_eq!(answer.status, StatusCode::SEE_OTHER);
    let attempt = answer.cookie(cookies::SIGN_IN).unwrap();
    (answer.location().to_owned(), attempt)
}

/// GitHub sending the browser back with these parameters.
async fn come_back(app: &Router, params: &str, attempt: Option<&str>) -> Answer {
    let cookie = attempt.map(|value| format!("{}={value}", cookies::SIGN_IN));
    get(
        app,
        &format!("/api/auth/github/callback?{params}"),
        cookie.as_deref(),
    )
    .await
}

/// A whole sign-in that works: the session token.
async fn sign_in(app: &Router) -> String {
    let (url, attempt) = start(app, "/").await;
    let state = query(&url, "state").unwrap();
    let back = come_back(app, &format!("code=abc&state={state}"), Some(&attempt)).await;
    back.cookie(cookies::SESSION).unwrap()
}

async fn count(pool: &PgPool, table: &str) -> i64 {
    let sql = match table {
        "users" => "SELECT count(*) FROM users",
        "sessions" => "SELECT count(*) FROM sessions",
        _ => unreachable!("{table}"),
    };
    sqlx::query_scalar(sql).fetch_one(pool).await.unwrap()
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_sign_in_opens_a_session_and_lets_go_of_the_github_token(pool: PgPool) {
    let github = github_for("octocat").await;
    let app = app(pool.clone(), Some(&github));

    let (url, attempt) = start(&app, "/acme/harbor%3Fx%3D1%23file%3Dsrc").await;
    assert!(url.starts_with(&format!("{}/login/oauth/authorize?", github.url)));
    assert_eq!(query(&url, "client_id").unwrap(), CLIENT_ID);
    assert_eq!(
        query(&url, "redirect_uri").unwrap(),
        "http://localhost:8080/api/auth/github/callback"
    );
    assert_eq!(query(&url, "code_challenge_method").unwrap(), "S256");
    let state = query(&url, "state").unwrap();
    let challenge = query(&url, "code_challenge").unwrap();
    let started = get(&app, "/api/auth/github?return_to=/", None).await;
    assert!(
        started
            .set_cookie("__Host-cc_signin")
            .unwrap()
            .ends_with("; Max-Age=600; Path=/; HttpOnly; Secure; SameSite=Lax")
    );

    let back = come_back(
        &app,
        &format!("code=the-code&state={state}"),
        Some(&attempt),
    )
    .await;
    assert_eq!(back.status, StatusCode::SEE_OTHER);
    assert_eq!(back.location(), "/acme/harbor?x=1#file=src");
    assert_eq!(back.headers[header::CACHE_CONTROL], "no-store");
    assert!(
        back.set_cookie(cookies::SIGN_IN)
            .unwrap()
            .contains("Max-Age=0")
    );
    let session = back.cookie(cookies::SESSION).unwrap();
    assert!(
        back.set_cookie(cookies::SESSION)
            .unwrap()
            .ends_with("; Max-Age=2592000; Path=/; HttpOnly; Secure; SameSite=Lax")
    );

    // The code is exchanged with the verifier behind the challenge.
    let exchange = github.bodies(TOKEN_PATH);
    assert_eq!(exchange.len(), 1);
    let form: Vec<(String, String)> = Url::parse(&format!("http://x/?{}", exchange[0]))
        .unwrap()
        .query_pairs()
        .into_owned()
        .collect();
    let field = |name: &str| {
        form.iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.clone())
            .unwrap()
    };
    assert_eq!(field("code"), "the-code");
    assert_eq!(field("client_secret"), CLIENT_SECRET);
    let verifier = RandomToken::parse(&field("code_verifier")).unwrap();
    assert_eq!(verifier.pkce_challenge(), challenge);

    // The user's token reads who they are, then is revoked.
    assert_eq!(
        github.requests("/user"),
        [Some(format!("Bearer {USER_TOKEN}"))]
    );
    assert_eq!(github.requests(REVOKE_PATH).len(), 1);
    assert!(github.bodies(REVOKE_PATH)[0].contains(USER_TOKEN));

    let answer = me(&app, &session).await;
    assert_eq!(answer.status, StatusCode::OK);
    assert_eq!(answer.headers[header::CACHE_CONTROL], "no-store");
    let json = answer.json();
    assert_eq!(json["githubId"], 4242);
    assert_eq!(json["login"], "octocat");
    assert_eq!(
        json["avatarUrl"],
        "https://avatars.githubusercontent.com/u/4242?v=4"
    );
    let since = json["memberSince"].as_str().unwrap();
    assert_eq!(since.len(), 20, "{since}");
    assert!(since.ends_with('Z'));

    // Nothing in the database opens the session or reaches GitHub.
    let rows: Vec<String> = sqlx::query_scalar(
        "SELECT row_to_json(u)::text FROM users u
         UNION ALL SELECT row_to_json(s)::text FROM sessions s",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(rows.len(), 2);
    for row in rows {
        assert!(!row.contains(USER_TOKEN), "{row}");
        assert!(!row.contains(&session), "{row}");
        assert!(!row.contains("hidden@example.com"), "{row}");
    }
    let hash: Vec<u8> = sqlx::query_scalar("SELECT token_hash FROM sessions")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(hash, RandomToken::parse(&session).unwrap().hash());
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn signing_in_again_updates_the_same_user(pool: PgPool) {
    let first = github_for("octocat").await;
    let first_session = sign_in(&app(pool.clone(), Some(&first))).await;
    let renamed = github_for("octo-renamed").await;
    let app = app(pool.clone(), Some(&renamed));
    let second_session = sign_in(&app).await;

    assert_ne!(first_session, second_session);
    assert_eq!(count(&pool, "users").await, 1);
    assert_eq!(count(&pool, "sessions").await, 2);
    assert_eq!(
        me(&app, &first_session).await.json()["login"],
        "octo-renamed"
    );

    // Signing in again from a signed-in browser replaces its session.
    let (url, attempt) = start(&app, "/").await;
    let state = query(&url, "state").unwrap();
    let cookie = format!(
        "{}={attempt}; {}={second_session}",
        cookies::SIGN_IN,
        cookies::SESSION
    );
    let back = get(
        &app,
        &format!("/api/auth/github/callback?code=abc&state={state}"),
        Some(&cookie),
    )
    .await;
    let third_session = back.cookie(cookies::SESSION).unwrap();
    assert_eq!(count(&pool, "sessions").await, 2);
    assert_eq!(
        me(&app, &second_session).await.status,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(me(&app, &third_session).await.status, StatusCode::OK);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_sign_in_that_does_not_belong_to_this_browser_fails(pool: PgPool) {
    let github = github_for("octocat").await;
    let app = app(pool.clone(), Some(&github));
    let (url, attempt) = start(&app, "/acme/harbor").await;
    let state = query(&url, "state").unwrap();
    let other = RandomToken::generate().unwrap();

    let expired = SignInAttempt {
        state: RandomToken::parse(&state).unwrap(),
        verifier: RandomToken::generate().unwrap(),
        started_at: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs()
            - 601,
        return_to: ReturnTo::parse(Some("/acme/harbor")),
    };
    let expired = cookies::sign_in(&expired);
    let expired = expired.to_str().unwrap();
    let expired = expired[cookies::SIGN_IN.len() + 1..]
        .split(';')
        .next()
        .unwrap();

    for (params, cookie, location) in [
        (
            format!("code=abc&state={}", other.as_str()),
            Some(attempt.as_str()),
            "/acme/harbor?signin=failed",
        ),
        (
            "code=abc".to_owned(),
            Some(attempt.as_str()),
            "/acme/harbor?signin=failed",
        ),
        (format!("code=abc&state={state}"), None, "/?signin=failed"),
        (
            format!("code=abc&state={state}"),
            Some("garbage"),
            "/?signin=failed",
        ),
        (
            format!("code=abc&state={state}"),
            Some(expired),
            "/acme/harbor?signin=failed",
        ),
    ] {
        let back = come_back(&app, &params, cookie).await;
        assert_eq!(back.status, StatusCode::SEE_OTHER, "{params}");
        assert_eq!(back.location(), location, "{params} {cookie:?}");
        assert!(back.cookie(cookies::SESSION).is_none());
        assert!(
            back.set_cookie(cookies::SIGN_IN)
                .unwrap()
                .contains("Max-Age=0")
        );
    }
    assert!(github.requests(TOKEN_PATH).is_empty());
    assert_eq!(count(&pool, "sessions").await, 0);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_refusal_on_github_comes_back_cancelled(pool: PgPool) {
    let github = github_for("octocat").await;
    let app = app(pool.clone(), Some(&github));
    let (url, attempt) = start(&app, "/acme/harbor").await;
    let state = query(&url, "state").unwrap();

    let back = come_back(
        &app,
        &format!("error=access_denied&error_description=denied&state={state}"),
        Some(&attempt),
    )
    .await;
    assert_eq!(back.location(), "/acme/harbor?signin=cancelled");
    let back = come_back(
        &app,
        &format!("error=redirect_uri_mismatch&state={state}"),
        Some(&attempt),
    )
    .await;
    assert_eq!(back.location(), "/acme/harbor?signin=failed");
    assert!(github.requests(TOKEN_PATH).is_empty());
    assert_eq!(count(&pool, "users").await, 0);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn github_failing_fails_the_sign_in(pool: PgPool) {
    let cases = [
        (
            TOKEN_PATH,
            Reply::Json(200, r#"{"error":"bad_verification_code"}"#.into()),
        ),
        (TOKEN_PATH, Reply::Json(500, "{}".into())),
        (
            "/user",
            Reply::Json(401, r#"{"message":"Bad credentials"}"#.into()),
        ),
        (
            "/user",
            Reply::Json(200, r#"{"id":1,"login":"not a login"}"#.into()),
        ),
    ];
    for (path, reply) in cases {
        let github = github_for("octocat").await;
        github.on(path, [reply]);
        let app = app(pool.clone(), Some(&github));
        let (url, attempt) = start(&app, "/x").await;
        let state = query(&url, "state").unwrap();
        let back = come_back(&app, &format!("code=abc&state={state}"), Some(&attempt)).await;
        assert_eq!(back.location(), "/x?signin=failed", "{path}");
        assert!(back.cookie(cookies::SESSION).is_none());
        if path == "/user" {
            // The token was handed out: it is revoked all the same.
            assert_eq!(github.requests(REVOKE_PATH).len(), 1);
        }
    }
    assert_eq!(count(&pool, "sessions").await, 0);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_failed_revocation_does_not_fail_the_sign_in(pool: PgPool) {
    let github = github_for("octocat").await;
    github.on(REVOKE_PATH, [Reply::Json(500, "{}".into())]);
    let session = sign_in(&app(pool.clone(), Some(&github))).await;
    assert_eq!(count(&pool, "sessions").await, 1);
    assert!(!session.is_empty());
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_browser_that_leaves_half_way_does_not_stop_the_revocation(pool: PgPool) {
    let github = github_for("octocat").await;
    github.on(
        "/user",
        [Reply::SlowJson(
            Duration::from_millis(300),
            200,
            r#"{"id":4242,"login":"octocat"}"#.into(),
        )],
    );
    let app = app(pool, Some(&github));
    let (url, attempt) = start(&app, "/").await;
    let state = query(&url, "state").unwrap();

    let params = format!("code=abc&state={state}");
    let left = tokio::time::timeout(
        Duration::from_millis(50),
        come_back(&app, &params, Some(&attempt)),
    )
    .await;
    assert!(left.is_err(), "the browser left before the answer");
    for _ in 0..100 {
        if !github.requests(REVOKE_PATH).is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(github.requests(REVOKE_PATH).len(), 1);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_hostile_return_path_goes_home(pool: PgPool) {
    let github = github_for("octocat").await;
    let app = app(pool, Some(&github));
    for hostile in ["https://evil.example", "//evil.example", "/%5Cevil.example"] {
        let (url, attempt) = start(&app, hostile).await;
        let state = query(&url, "state").unwrap();
        let back = come_back(
            &app,
            &format!("error=access_denied&state={state}"),
            Some(&attempt),
        )
        .await;
        assert_eq!(back.location(), "/?signin=cancelled", "{hostile}");
    }
    let long = format!("/{}", "a".repeat(600));
    let (url, attempt) = start(&app, &long).await;
    let state = query(&url, "state").unwrap();
    let back = come_back(&app, &format!("code=abc&state={state}"), Some(&attempt)).await;
    assert_eq!(back.location(), "/");
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn an_unknown_or_ended_session_is_signed_out(pool: PgPool) {
    let github = github_for("octocat").await;
    let app = app(pool.clone(), Some(&github));

    let answer = get(&app, "/api/me", None).await;
    assert_eq!(answer.status, StatusCode::UNAUTHORIZED);
    assert_eq!(answer.json()["code"], "signed_out");
    assert!(answer.set_cookie(cookies::SESSION).is_none());

    let unknown = RandomToken::generate().unwrap();
    let answer = me(&app, unknown.as_str()).await;
    assert_eq!(answer.status, StatusCode::UNAUTHORIZED);
    assert!(
        answer
            .set_cookie(cookies::SESSION)
            .unwrap()
            .contains("Max-Age=0")
    );
    let answer = me(&app, "not-a-token").await;
    assert_eq!(answer.status, StatusCode::UNAUTHORIZED);
    assert!(
        answer
            .set_cookie(cookies::SESSION)
            .unwrap()
            .contains("Max-Age=0")
    );

    let session = sign_in(&app).await;
    sqlx::query("UPDATE sessions SET expires_at = now() - interval '1 second'")
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(me(&app, &session).await.status, StatusCode::UNAUTHORIZED);

    // The next sign-in clears it away.
    sign_in(&app).await;
    assert_eq!(count(&pool, "sessions").await, 1);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_route_that_sets_another_cookie_keeps_the_session_cookie_up_to_date(pool: PgPool) {
    let github = github_for("octocat").await;
    let app = app(pool.clone(), Some(&github));

    // A failed sign-in clears its own cookie, and a session cookie that
    // opens nothing as well.
    let unknown = RandomToken::generate().unwrap();
    let cookie = format!("{}={}", cookies::SESSION, unknown.as_str());
    let back = get(
        &app,
        "/api/auth/github/callback?code=abc&state=x",
        Some(&cookie),
    )
    .await;
    assert!(
        back.set_cookie(cookies::SIGN_IN)
            .unwrap()
            .contains("Max-Age=0")
    );
    assert!(
        back.set_cookie(cookies::SESSION)
            .unwrap()
            .contains("Max-Age=0")
    );

    // Starting a sign-in with a session due for refresh renews its cookie.
    let session = sign_in(&app).await;
    sqlx::query("UPDATE sessions SET refreshed_at = now() - interval '25 hours'")
        .execute(&pool)
        .await
        .unwrap();
    let cookie = format!("{}={session}", cookies::SESSION);
    let started = get(&app, "/api/auth/github?return_to=/", Some(&cookie)).await;
    assert!(started.set_cookie(cookies::SIGN_IN).is_some());
    assert_eq!(started.cookie(cookies::SESSION).unwrap(), session);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_visit_counts_for_its_own_day(pool: PgPool) {
    let github = github_for("octocat").await;
    let app = app(pool.clone(), Some(&github));
    let session = sign_in(&app).await;
    let set = |when: &'static str| {
        let pool = pool.clone();
        async move {
            sqlx::query(when).execute(&pool).await.unwrap();
        }
    };
    // Late yesterday, less than 24 hours ago: today is another visit.
    set("UPDATE sessions
         SET refreshed_at = date_trunc('day', now(), 'UTC') - interval '1 second'")
    .await;
    set("UPDATE users
         SET last_seen_at = date_trunc('day', now(), 'UTC') - interval '1 second'")
    .await;
    assert!(
        me(&app, &session)
            .await
            .set_cookie(cookies::SESSION)
            .is_some()
    );
    let seen: bool =
        sqlx::query_scalar("SELECT last_seen_at >= date_trunc('day', now(), 'UTC') FROM users")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert!(seen);
    // At midnight: today's visit is noted already.
    set("UPDATE sessions SET refreshed_at = date_trunc('day', now(), 'UTC')").await;
    assert!(
        me(&app, &session)
            .await
            .set_cookie(cookies::SESSION)
            .is_none()
    );
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn requests_of_one_page_note_a_single_visit(pool: PgPool) {
    let github = github_for("octocat").await;
    let app = app(pool.clone(), Some(&github));
    let session = sign_in(&app).await;
    sqlx::query("UPDATE sessions SET refreshed_at = now() - interval '25 hours'")
        .execute(&pool)
        .await
        .unwrap();
    // Each read the session before any pushed it back.
    let found = users::find_session(&pool, &RandomToken::parse(&session).unwrap().hash())
        .await
        .unwrap()
        .unwrap();
    assert!(found.stale);
    let (one, two, three) = tokio::join!(
        users::refresh_session(&pool, &found),
        users::refresh_session(&pool, &found),
        users::refresh_session(&pool, &found),
    );
    let pushed = [one, two, three].map(Result::unwrap);
    assert_eq!(pushed.iter().filter(|pushed| **pushed).count(), 1);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_session_in_use_is_pushed_back_once_a_day(pool: PgPool) {
    let github = github_for("octocat").await;
    let app = app(pool.clone(), Some(&github));
    let session = sign_in(&app).await;
    let dates = || async {
        sqlx::query_as::<_, (String, String)>(
            "SELECT s.expires_at::text, s.refreshed_at::text FROM sessions s",
        )
        .fetch_one(&pool)
        .await
        .unwrap()
    };

    let before = dates().await;
    let answer = me(&app, &session).await;
    assert_eq!(answer.status, StatusCode::OK);
    assert!(answer.set_cookie(cookies::SESSION).is_none());
    assert_eq!(dates().await, before);

    sqlx::query(
        "UPDATE sessions SET refreshed_at = now() - interval '25 hours',
                             expires_at = now() + interval '29 days'",
    )
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query("UPDATE users SET last_seen_at = now() - interval '25 hours'")
        .execute(&pool)
        .await
        .unwrap();
    let answer = me(&app, &session).await;
    assert_eq!(answer.status, StatusCode::OK);
    assert_eq!(answer.cookie(cookies::SESSION).unwrap(), session);
    assert_eq!(answer.headers[header::CACHE_CONTROL], "no-store");
    let pushed: bool = sqlx::query_scalar(
        "SELECT expires_at > now() + interval '29 days 23 hours'
            AND refreshed_at > now() - interval '1 minute'
         FROM sessions",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(pushed);
    // A refresh already done is not done again.
    let found = users::find_session(&pool, &RandomToken::parse(&session).unwrap().hash())
        .await
        .unwrap()
        .unwrap();
    assert!(!users::refresh_session(&pool, &found).await.unwrap());
    let seen: bool =
        sqlx::query_scalar("SELECT last_seen_at > now() - interval '1 minute' FROM users")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert!(seen);
}

fn post(uri: &str, origin: Option<&str>, session: Option<&str>) -> Request<Body> {
    let mut request = Request::builder().method(Method::POST).uri(uri);
    if let Some(origin) = origin {
        request = request.header(header::ORIGIN, origin);
    }
    if let Some(session) = session {
        request = request.header(header::COOKIE, format!("{}={session}", cookies::SESSION));
    }
    request.body(Body::empty()).unwrap()
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn signing_out_ends_the_session(pool: PgPool) {
    let github = github_for("octocat").await;
    let app = app(pool.clone(), Some(&github));
    let session = sign_in(&app).await;
    let other = sign_in(&app).await;

    let answer = send(
        &app,
        post("/api/auth/signout", Some(ORIGIN), Some(&session)),
    )
    .await;
    assert_eq!(answer.status, StatusCode::NO_CONTENT);
    assert!(
        answer
            .set_cookie(cookies::SESSION)
            .unwrap()
            .contains("Max-Age=0")
    );
    assert_eq!(me(&app, &session).await.status, StatusCode::UNAUTHORIZED);
    // Only this browser is signed out.
    assert_eq!(me(&app, &other).await.status, StatusCode::OK);

    let again = send(&app, post("/api/auth/signout", Some(ORIGIN), None)).await;
    assert_eq!(again.status, StatusCode::NO_CONTENT);
}

fn delete_me(origin: Option<&str>, session: Option<&str>) -> Request<Body> {
    let mut request = post("/api/me", origin, session);
    *request.method_mut() = Method::DELETE;
    request
}

/// The city of `Acme/harbor`, stored.
async fn stored_city(pool: &PgPool) {
    let mut result: AnalysisResult = serde_json::from_str(include_str!(
        "../../../web/src/data/generated/sample-result.json"
    ))
    .unwrap();
    result.repo.owner = "Acme".to_owned();
    result.repo.name = "harbor".to_owned();
    result.sha = "a".repeat(40);
    save(pool, &encode(&result).unwrap(), Dates::default())
        .await
        .unwrap();
}

/// An analysis of `Acme/harbor`, its city stored, launched by the user who
/// signed in last.
async fn launched_analysis(pool: &PgPool) -> i64 {
    stored_city(pool).await;
    let repo: i64 = sqlx::query_scalar("SELECT id FROM repos WHERE name = 'harbor'")
        .fetch_one(pool)
        .await
        .unwrap();
    sqlx::query_scalar(
        "INSERT INTO analyses (repo_id, sha, committed_at, analyzer_version, requested_by, cost)
         VALUES ($1, repeat('a', 40), now(), '1', (SELECT max(id) FROM users), 1)
         RETURNING id",
    )
    .bind(repo)
    .fetch_one(pool)
    .await
    .unwrap()
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn deleting_an_account_removes_the_user_and_every_session(pool: PgPool) {
    let github = github_for("octocat").await;
    let app = app(pool.clone(), Some(&github));
    let session = sign_in(&app).await;
    let other = sign_in(&app).await;
    let analysis = launched_analysis(&pool).await;

    let answer = send(&app, delete_me(Some(ORIGIN), Some(&session))).await;
    assert_eq!(answer.status, StatusCode::NO_CONTENT);
    assert!(
        answer
            .set_cookie(cookies::SESSION)
            .unwrap()
            .contains("Max-Age=0")
    );
    assert_eq!(count(&pool, "users").await, 0);
    assert_eq!(count(&pool, "sessions").await, 0);
    assert_eq!(me(&app, &session).await.status, StatusCode::UNAUTHORIZED);
    assert_eq!(me(&app, &other).await.status, StatusCode::UNAUTHORIZED);

    // The analysis stays, launched by no one.
    let launcher: Option<i64> =
        sqlx::query_scalar("SELECT requested_by FROM analyses WHERE id = $1")
            .bind(analysis)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(launcher, None);
    // And its city still opens, for everyone.
    let city = get(&app, "/api/cities/acme/harbor", None).await;
    assert_eq!(city.status, StatusCode::OK);

    // Signing in again makes a new account.
    let again = sign_in(&app).await;
    assert_eq!(me(&app, &again).await.json()["login"], "octocat");
    assert_eq!(count(&pool, "users").await, 1);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn deleting_an_account_needs_a_session_and_this_site(pool: PgPool) {
    let github = github_for("octocat").await;
    let app = app(pool.clone(), Some(&github));
    let session = sign_in(&app).await;

    let signed_out = send(&app, delete_me(Some(ORIGIN), None)).await;
    assert_eq!(signed_out.status, StatusCode::UNAUTHORIZED);
    assert_eq!(signed_out.json()["code"], "signed_out");

    for origin in [None, Some("https://evil.example")] {
        let answer = send(&app, delete_me(origin, Some(&session))).await;
        assert_eq!(answer.status, StatusCode::FORBIDDEN, "{origin:?}");
        assert_eq!(answer.json()["code"], "bad_origin");
    }
    assert_eq!(count(&pool, "users").await, 1);
    assert_eq!(me(&app, &session).await.status, StatusCode::OK);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn an_account_deleted_twice_at_once_is_simply_deleted(pool: PgPool) {
    let github = github_for("octocat").await;
    let app = app(pool.clone(), Some(&github));
    let session = sign_in(&app).await;

    // Two clicks, or two tabs: both requests may read the session before
    // either deletes the user.
    let (first, second) = tokio::join!(
        send(&app, delete_me(Some(ORIGIN), Some(&session))),
        send(&app, delete_me(Some(ORIGIN), Some(&session))),
    );
    let statuses = [first.status, second.status];
    assert!(statuses.contains(&StatusCode::NO_CONTENT), "{statuses:?}");
    for status in statuses {
        assert!(
            [StatusCode::NO_CONTENT, StatusCode::UNAUTHORIZED].contains(&status),
            "{status}"
        );
    }
    assert_eq!(count(&pool, "users").await, 0);
    // Deleting a user already gone is no error either.
    users::delete(&pool, 1).await.unwrap();
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_database_down_deletes_nothing(pool: PgPool) {
    let github = github_for("octocat").await;
    let app = app(pool.clone(), Some(&github));
    let session = sign_in(&app).await;
    pool.close().await;
    let answer = send(&app, delete_me(Some(ORIGIN), Some(&session))).await;
    assert_eq!(answer.status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(answer.json()["code"], "unavailable");
    assert!(answer.set_cookie(cookies::SESSION).is_none());
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn changes_from_another_origin_are_refused(pool: PgPool) {
    let github = github_for("octocat").await;
    let app = app(pool.clone(), Some(&github));
    let session = sign_in(&app).await;

    for origin in [
        None,
        Some("https://evil.example"),
        Some("http://localhost:5173"),
    ] {
        let answer = send(&app, post("/api/auth/signout", origin, Some(&session))).await;
        assert_eq!(answer.status, StatusCode::FORBIDDEN, "{origin:?}");
        assert_eq!(answer.json()["code"], "bad_origin");
    }
    assert_eq!(me(&app, &session).await.status, StatusCode::OK);
    // Reading needs no origin.
    assert_eq!(get(&app, "/api/health", None).await.status, StatusCode::OK);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn without_the_github_app_nobody_signs_in(pool: PgPool) {
    let app = app(pool, None);
    let answer = get(&app, "/api/auth/github?return_to=/", None).await;
    assert_eq!(answer.status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(answer.json()["code"], "sign_in_unavailable");
    assert!(answer.set_cookie(cookies::SIGN_IN).is_none());
    assert_eq!(get(&app, "/api/health", None).await.status, StatusCode::OK);
    assert_eq!(
        get(&app, "/api/me", None).await.status,
        StatusCode::UNAUTHORIZED
    );
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_database_down_is_not_taken_for_signed_out(pool: PgPool) {
    let github = github_for("octocat").await;
    let app = app(pool.clone(), Some(&github));
    let session = sign_in(&app).await;
    pool.close().await;
    let answer = me(&app, &session).await;
    assert_eq!(answer.status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(answer.json()["code"], "unavailable");
    assert!(answer.set_cookie(cookies::SESSION).is_none());
}

/// Everything the server logs, at every level.
#[derive(Clone, Default)]
struct Logs(Arc<Mutex<Vec<u8>>>);

impl Write for Logs {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn no_secret_reaches_the_logs(pool: PgPool) {
    // Global: a subscriber set for this thread only misses events whose
    // call sites other tests, running at the same time, have already
    // registered with no subscriber. Those tests log here too, which only
    // widens the check.
    let logs = Logs::default();
    let writer = logs.clone();
    let subscriber = tracing_subscriber::fmt()
        .with_env_filter("trace,hyper=info,h2=info,reqwest=info,sqlx=info")
        .with_writer(move || writer.clone())
        .finish();
    tracing::subscriber::set_global_default(subscriber).unwrap();

    let github = github_for("octocat").await;
    let app = app(pool.clone(), Some(&github));
    let session = sign_in(&app).await;
    me(&app, &session).await;
    github.on(REVOKE_PATH, [Reply::Json(500, "{}".into())]);
    github.on("/user", [Reply::Json(500, "{}".into())]);
    let (url, attempt) = start(&app, "/").await;
    let state = query(&url, "state").unwrap();
    // GitHub's code travels in the address of the callback.
    let code = "gh-code-never-logged";
    come_back(&app, &format!("code={code}&state={state}"), Some(&attempt)).await;
    send(
        &app,
        post("/api/auth/signout", Some(ORIGIN), Some(&session)),
    )
    .await;

    github.on(
        TOKEN_PATH,
        [Reply::Json(
            200,
            r#"{"error":"incorrect_client_credentials"}"#.into(),
        )],
    );
    let (url, attempt_2) = start(&app, "/").await;
    let state = query(&url, "state").unwrap();
    come_back(&app, &format!("code=abc&state={state}"), Some(&attempt_2)).await;

    let logs = String::from_utf8(logs.0.lock().unwrap().clone()).unwrap();
    assert!(logs.contains("sign-in failed"), "{logs}");
    // A misconfigured App says so.
    assert!(logs.contains("incorrect_client_credentials"), "{logs}");
    for secret in [
        USER_TOKEN,
        CLIENT_SECRET,
        code,
        session.as_str(),
        attempt.as_str(),
    ] {
        assert!(!logs.contains(secret), "{secret} in {logs}");
    }
}
