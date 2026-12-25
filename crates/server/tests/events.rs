//! Following an analysis live over server-sent events, against a real
//! Postgres (`just db-up`) and a fake GitHub.

// Test helpers are not `#[test]` functions, so clippy.toml does not cover them.
#![allow(clippy::unwrap_used)]

#[path = "support/fake_github.rs"]
mod fake_github;

use std::net::SocketAddr;
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use analyzer::Step;
use axum::Router;
use axum::body::Body;
use axum::extract::connect_info::MockConnectInfo;
use axum::http::{Request, StatusCode, header};
use fake_github::{FakeGithub, Reply, SHA, tarball};
use http_body_util::BodyExt;
use serde_json::Value;
use server::auth::Auth;
use server::github::{Descriptions, RepoName};
use server::http::limits::Limits;
use server::http::{AppState, router};
use server::ingest::Limits as IngestLimits;
use server::queue::{AnalysisId, Analyze, Guards, Queue, QueueConfig, Submitted};
use server::rate_limit::ClientIp;
use server::views::Views;
use sqlx::PgPool;
use tower::ServiceExt;

const ORIGIN: &str = "http://localhost:8080";

/// A GitHub that knows `acme/{name}` for each name, all at the same commit.
async fn github(names: &[&str]) -> FakeGithub {
    let github = FakeGithub::start().await;
    let archive = tarball(&[
        ("src/index.ts", b"import { a } from './a'\n"),
        ("src/a.ts", b"export const a = 1;\n"),
    ]);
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
                    r#"[{{"sha":"{SHA}","commit":{{"committer":{{"date":"2026-11-20T09:15:00Z"}}}}}}]"#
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

/// The real analysis, after telling its steps one by one, `pause` apart.
fn stepped_analysis(pause: Duration) -> Analyze {
    Arc::new(move |repo, sha, files, ignored, on_step| {
        for step in [
            Step::Parsing {
                parsed: 0,
                total: 2,
            },
            Step::Parsing {
                parsed: 2,
                total: 2,
            },
            Step::Resolving {
                resolved: 1,
                total: 1,
            },
            Step::Mapping,
            Step::Mapped { islands: 1 },
        ] {
            on_step(step);
            std::thread::sleep(pause);
        }
        analyzer::analyze(repo, sha, files, ignored)
    })
}

/// Parsing counts told every `every` for `long`.
fn chatty_analysis(long: Duration, every: Duration) -> Analyze {
    Arc::new(move |repo, sha, files, ignored, on_step| {
        let started = Instant::now();
        let mut parsed = 0;
        while started.elapsed() < long {
            parsed += 1;
            on_step(Step::Parsing {
                parsed,
                total: u32::MAX,
            });
            if every.is_zero() {
                std::thread::yield_now();
            } else {
                std::thread::sleep(every);
            }
        }
        analyzer::analyze(repo, sha, files, ignored)
    })
}

fn config(workers: usize) -> QueueConfig {
    QueueConfig {
        workers,
        heartbeat_every: Duration::from_millis(50),
        stale_after: Duration::from_secs(5),
        poll_every: Duration::from_millis(20),
        ..QueueConfig::default()
    }
}

struct Site {
    app: Router,
    queue: Queue,
}

fn site(pool: &PgPool, github: &FakeGithub, config: QueueConfig, analyze: Analyze) -> Site {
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

async fn queued(queue: &Queue, name: &str) -> AnalysisId {
    let repo = RepoName::parse(&format!("acme/{name}")).unwrap();
    match queue.submit(&repo).await.unwrap().1 {
        Submitted::Queued(id) => id,
        other => panic!("{name} was not queued: {other:?}"),
    }
}

/// An open stream of events.
struct Events {
    body: Body,
    buffer: String,
}

impl Events {
    /// The next event, its name and data; none once the stream ends.
    async fn next(&mut self, within: Duration) -> Option<(String, Value)> {
        match tokio::time::timeout(within, self.read()).await {
            Ok(event) => event,
            Err(_) => panic!("no event within {within:?}"),
        }
    }

    async fn read(&mut self) -> Option<(String, Value)> {
        loop {
            if let Some(end) = self.buffer.find("\n\n") {
                let block: String = self.buffer.drain(..end + 2).collect();
                let mut name = String::new();
                let mut data = String::new();
                for line in block.lines() {
                    if let Some(value) = line.strip_prefix("event: ") {
                        name = value.to_owned();
                    } else if let Some(value) = line.strip_prefix("data: ") {
                        data.push_str(value);
                    }
                }
                // A comment that keeps the connection open.
                if name.is_empty() {
                    continue;
                }
                return Some((name, serde_json::from_str(&data).unwrap()));
            }
            let frame = self.body.frame().await?.unwrap();
            if let Ok(bytes) = frame.into_data() {
                self.buffer.push_str(std::str::from_utf8(&bytes).unwrap());
            }
        }
    }

    /// Every `progress` event up to `end`, then checks the stream closes.
    async fn until_end(&mut self) -> Vec<Value> {
        let mut pictures = Vec::new();
        loop {
            match self.next(Duration::from_secs(10)).await {
                Some((name, picture)) if name == "progress" => pictures.push(picture),
                Some((name, _)) if name == "end" => break,
                other => panic!("unexpected {other:?}"),
            }
        }
        assert!(self.next(Duration::from_secs(1)).await.is_none());
        pictures
    }
}

async fn open(app: &Router, id: i64) -> Result<Events, (StatusCode, Value)> {
    let request = Request::get(format!("/api/analyses/{id}/events"))
        .body(Body::empty())
        .unwrap();
    let response = app.clone().oneshot(request).await.unwrap();
    let status = response.status();
    if status != StatusCode::OK {
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        return Err((status, serde_json::from_slice(&bytes).unwrap()));
    }
    let headers = response.headers();
    assert_eq!(headers[header::CONTENT_TYPE], "text/event-stream");
    assert_eq!(headers[header::CACHE_CONTROL], "no-store");
    assert_eq!(headers["x-accel-buffering"], "no");
    Ok(Events {
        body: response.into_body(),
        buffer: String::new(),
    })
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_build_streams_its_steps_then_ends(pool: PgPool) {
    let github = github(&["harbor"]).await;
    let site = site(
        &pool,
        &github,
        config(1),
        stepped_analysis(Duration::from_millis(300)),
    );
    let id = queued(&site.queue, "harbor").await;
    let mut events = open(&site.app, id.0).await.ok().unwrap();
    let running = site.queue.start();

    let pictures = events.until_end().await;
    let first = &pictures[0];
    assert_eq!(first["state"], "queued");
    assert_eq!(first["position"], 1);
    assert_eq!(first["repo"], "acme/harbor");
    assert!(first["live"].is_null());

    let steps: Vec<&str> = pictures
        .iter()
        .filter_map(|picture| picture["live"]["step"].as_str())
        .collect();
    let mut order = steps.clone();
    order.dedup();
    order.retain(|step| ["parsing", "resolving", "mapping"].contains(step));
    assert_eq!(order, ["parsing", "resolving", "mapping"], "{steps:?}");
    let building: Vec<&Value> = pictures
        .iter()
        .filter(|picture| picture["state"] == "building")
        .collect();
    // Live from the start: the run is announced once its progress is.
    assert!(building.iter().all(|picture| picture["live"].is_object()));
    // The stage follows the run, not the database a moment behind it.
    for picture in &building {
        let stage = match picture["live"]["step"].as_str().unwrap() {
            "downloading" => "downloading",
            "storing" => "storing",
            _ => "analyzing",
        };
        assert_eq!(picture["stage"], stage, "{picture}");
    }
    let parsed = building
        .iter()
        .rfind(|picture| picture["live"]["step"] == "parsing")
        .unwrap();
    assert_eq!(parsed["live"]["parsedFiles"], 2);
    assert_eq!(parsed["live"]["filesToParse"], 2);
    assert_eq!(parsed["live"]["keptFiles"], 2);
    assert_eq!(parsed["stage"], "analyzing");
    let mapped = building
        .iter()
        .rfind(|picture| picture["live"]["step"] == "mapping")
        .unwrap();
    assert_eq!(mapped["live"]["islands"], 1);
    assert_eq!(mapped["live"]["resolvedImports"], 1);

    let last = pictures.last().unwrap();
    assert_eq!(last["state"], "done");
    assert!(last["live"].is_null());
    assert!(last["finishedAt"].is_string());
    // Never twice the same picture in a row.
    assert!(pictures.windows(2).all(|pair| pair[0] != pair[1]));
    running.stop().await;
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn the_rank_in_line_moves_as_soon_as_the_line_does(pool: PgPool) {
    let github = github(&["harbor", "dock"]).await;
    let site = site(&pool, &github, config(0), stepped_analysis(Duration::ZERO));
    let first = queued(&site.queue, "harbor").await;
    let second = queued(&site.queue, "dock").await;
    let mut events = open(&site.app, second.0).await.ok().unwrap();
    let (_, picture) = events.next(Duration::from_secs(1)).await.unwrap();
    assert_eq!(picture["position"], 2);

    assert!(site.queue.cancel(first).await.unwrap());
    // Well before the database is read again on its own, every 2 s.
    let (name, picture) = events.next(Duration::from_millis(500)).await.unwrap();
    assert_eq!(name, "progress");
    assert_eq!(picture["position"], 1);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn an_analysis_over_gives_one_picture_then_ends(pool: PgPool) {
    let github = github(&["harbor"]).await;
    let site = site(&pool, &github, config(0), stepped_analysis(Duration::ZERO));
    let id = queued(&site.queue, "harbor").await;
    assert!(site.queue.cancel(id).await.unwrap());

    let mut events = open(&site.app, id.0).await.ok().unwrap();
    let pictures = events.until_end().await;
    assert_eq!(pictures.len(), 1);
    assert_eq!(pictures[0]["state"], "cancelled");
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn an_unknown_analysis_is_not_found(pool: PgPool) {
    let github = github(&[]).await;
    let site = site(&pool, &github, config(0), stepped_analysis(Duration::ZERO));
    for uri in ["/api/analyses/404/events", "/api/analyses/abc/events"] {
        let request = Request::get(uri).body(Body::empty()).unwrap();
        let response = site.app.clone().oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::NOT_FOUND, "{uri}");
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body["code"], "not_found");
    }
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn streams_close_when_the_server_stops(pool: PgPool) {
    let github = github(&["harbor"]).await;
    let site = site(&pool, &github, config(0), stepped_analysis(Duration::ZERO));
    let id = queued(&site.queue, "harbor").await;
    let running = site.queue.start();
    let mut events = open(&site.app, id.0).await.ok().unwrap();
    assert!(events.next(Duration::from_secs(1)).await.is_some());

    running.stop().await;
    assert!(events.next(Duration::from_secs(1)).await.is_none());
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn counts_come_four_times_a_second_at_most(pool: PgPool) {
    let github = github(&["harbor"]).await;
    let site = site(
        &pool,
        &github,
        config(1),
        chatty_analysis(Duration::from_millis(1_500), Duration::from_millis(1)),
    );
    let id = queued(&site.queue, "harbor").await;
    let mut events = open(&site.app, id.0).await.ok().unwrap();
    let running = site.queue.start();

    let pictures = events.until_end().await;
    let parsing = pictures
        .iter()
        .filter(|picture| picture["live"]["step"] == "parsing")
        .count();
    // 1.5 s of counts: 6 pictures at 4 a second, and the first at once.
    assert!((3..=8).contains(&parsing), "{parsing} pictures");
    running.stop().await;
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn streams_are_bounded(pool: PgPool) {
    let github = github(&["harbor"]).await;
    let mut config = config(0);
    config.followers = 1;
    let site = site(&pool, &github, config, stepped_analysis(Duration::ZERO));
    let id = queued(&site.queue, "harbor").await;

    let events = open(&site.app, id.0).await.ok().unwrap();
    let (status, body) = open(&site.app, id.0).await.err().unwrap();
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(body["code"], "unavailable");

    drop(events);
    assert!(open(&site.app, id.0).await.is_ok());
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn an_address_keeps_eight_streams_open_at_most(pool: PgPool) {
    let github = github(&["harbor"]).await;
    let site = site(&pool, &github, config(0), stepped_analysis(Duration::ZERO));
    let id = queued(&site.queue, "harbor").await;

    let mut streams = Vec::new();
    for _ in 0..8 {
        streams.push(open(&site.app, id.0).await.ok().unwrap());
    }
    let (status, body) = open(&site.app, id.0).await.err().unwrap();
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(body["code"], "rate_limited");

    // A closed stream gives its place back.
    streams.pop();
    assert!(open(&site.app, id.0).await.is_ok());
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_build_past_its_time_ends_though_its_counts_still_move(pool: PgPool) {
    let github = github(&["harbor"]).await;
    let mut config = config(1);
    config.guards = Guards::Fixed {
        limits: IngestLimits::default(),
        analysis_timeout: Duration::from_millis(300),
    };
    // Counts keep coming, without a pause, well after the build failed.
    let site = site(
        &pool,
        &github,
        config,
        chatty_analysis(Duration::from_secs(3), Duration::ZERO),
    );
    let id = queued(&site.queue, "harbor").await;
    let mut events = open(&site.app, id.0).await.ok().unwrap();
    let running = site.queue.start();
    let opened = Instant::now();

    let pictures = events.until_end().await;
    let last = pictures.last().unwrap();
    assert_eq!(last["state"], "failed");
    assert_eq!(last["failure"], "analysis_timeout");
    assert!(
        opened.elapsed() < Duration::from_millis(1_500),
        "ended after {:?}",
        opened.elapsed()
    );
    running.stop().await;
}
