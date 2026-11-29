//! The analysis queue against a real Postgres (`just db-up`) and a fake
//! GitHub: each test gets a fresh database with the migrations applied.

// Test helpers are not `#[test]` functions, so clippy.toml does not cover them.
#![allow(clippy::unwrap_used)]

#[path = "support/fake_github.rs"]
mod fake_github;

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use fake_github::{FakeGithub, Reply, SHA, tarball};
use server::github::RepoName;
use server::ingest::Limits;
use server::queue::report::{Phase, Report};
use server::queue::{
    Analysis, AnalysisId, Analyze, Canceller, Failure, Guards, Queue, QueueConfig, Stage, State,
    Step, Submitted,
};
use server::settings;
use server::store::admin_analyses::{self, Acted};
use server::store::audit::Person;
use server::store::results;
use sqlx::PgPool;

const COMMITTED_AT: &str = "2026-11-20T09:15:00Z";

fn repo(name: &str) -> RepoName {
    RepoName::parse(&format!("acme/{name}")).unwrap()
}

/// A GitHub that knows `acme/{name}` for each name, all at the same commit
/// with the same two files.
async fn github(names: &[&str]) -> FakeGithub {
    let github = FakeGithub::start().await;
    let archive = tarball(&[
        (
            "src/index.ts",
            b"import { dock } from './dock';\nexport const harbor = dock;\n",
        ),
        ("src/dock.ts", b"export const dock = 1;\n"),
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

/// Guards below what a setting allows.
fn fixed(limits: Limits, analysis_timeout: Duration) -> Guards {
    Guards::Fixed {
        limits,
        analysis_timeout,
    }
}

fn config(workers: usize) -> QueueConfig {
    QueueConfig {
        workers,
        heartbeat_every: Duration::from_millis(50),
        stale_after: Duration::from_millis(300),
        poll_every: Duration::from_millis(20),
        // Settings changed by a test apply at once.
        settings_every: Duration::ZERO,
        ..QueueConfig::default()
    }
}

/// The real analysis, after a pause; records which repositories ran, in
/// order, and how many ran at once at most.
#[derive(Default)]
struct Probe {
    running: AtomicUsize,
    most: AtomicUsize,
    started: Mutex<Vec<String>>,
}

fn slow_analysis(pause: Duration, probe: &Arc<Probe>) -> Analyze {
    let probe = Arc::clone(probe);
    Arc::new(move |repo, sha, files, ignored, on_step| {
        probe.started.lock().unwrap().push(repo.name.clone());
        let now = probe.running.fetch_add(1, Ordering::SeqCst) + 1;
        probe.most.fetch_max(now, Ordering::SeqCst);
        // Analyzed first, so its steps show during the pause.
        let result = analyzer::analyze_with_progress(repo, sha, files, ignored, on_step);
        std::thread::sleep(pause);
        probe.running.fetch_sub(1, Ordering::SeqCst);
        result
    })
}

async fn queued(queue: &Queue, name: &str) -> AnalysisId {
    match queue.submit(&repo(name)).await.unwrap().1 {
        Submitted::Queued(id) => id,
        other => panic!("{name} was not queued: {other:?}"),
    }
}

async fn get(queue: &Queue, id: AnalysisId) -> Analysis {
    queue.get(id).await.unwrap().unwrap()
}

/// Waits until the analysis is in `state`, for 10 s at most.
async fn wait_for(queue: &Queue, id: AnalysisId, state: State) -> Analysis {
    for _ in 0..500 {
        let analysis = get(queue, id).await;
        if analysis.state == state {
            return analysis;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("never {state:?}: {:?}", get(queue, id).await);
}

/// How the last run of the analysis went, as the database keeps it.
async fn report(pool: &PgPool, id: AnalysisId) -> Option<Report> {
    let json: Option<String> =
        sqlx::query_scalar("SELECT report::text FROM analyses WHERE id = $1")
            .bind(id.0)
            .fetch_one(pool)
            .await
            .unwrap();
    json.map(|json| serde_json::from_str(&json).unwrap())
}

/// The steps of a report, and whether each one ended.
fn steps(report: &Report) -> Vec<(Phase, bool)> {
    report
        .steps
        .iter()
        .map(|span| (span.step, span.end_ms.is_some()))
        .collect()
}

async fn rows(pool: &PgPool) -> i64 {
    sqlx::query_scalar("SELECT count(*) FROM analyses")
        .fetch_one(pool)
        .await
        .unwrap()
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_request_becomes_a_stored_city(pool: PgPool) {
    let github = github(&["harbor"]).await;
    let queue = Queue::new(pool.clone(), github.client(None), config(1));
    let running = queue.start();

    let (snapshot, submitted) = queue.submit(&repo("harbor")).await.unwrap();
    assert_eq!(snapshot.committed_at, COMMITTED_AT);
    let Submitted::Queued(id) = submitted else {
        panic!("{submitted:?}");
    };
    let done = wait_for(&queue, id, State::Done).await;
    assert_eq!(done.failure, None);
    assert_eq!(done.stage, None);
    assert_eq!(done.attempts, 1);
    assert_eq!(done.analyzer_version, analyzer::ANALYZER_VERSION);

    assert!(results::exists(&pool, &repo("harbor"), SHA).await.unwrap());
    let committed: String = sqlx::query_scalar(
        "SELECT to_char(committed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"') FROM results",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(committed, COMMITTED_AT);
    // Its social preview is drawn and stored with it.
    let preview = results::preview_at(&pool, &repo("harbor"), SHA)
        .await
        .unwrap()
        .unwrap()
        .preview
        .unwrap();
    assert!(preview.starts_with(b"\x89PNG"));
    let shown = results::latest_shown(&pool, &repo("harbor"))
        .await
        .unwrap()
        .unwrap();
    assert!(shown.summary.is_some());

    // Asked again: the city is there, nothing is queued.
    let (_, again) = queue.submit(&repo("harbor")).await.unwrap();
    assert_eq!(again, Submitted::Ready);
    assert_eq!(rows(&pool).await, 1);
    running.stop().await;
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn simultaneous_requests_share_one_analysis(pool: PgPool) {
    let github = github(&["harbor"]).await;
    let queue = Queue::new(pool.clone(), github.client(None), config(0));

    let requests = (0..4).map(|_| {
        let queue = queue.clone();
        tokio::spawn(async move { queue.submit(&repo("harbor")).await.unwrap().1 })
    });
    let mut outcomes = Vec::new();
    for request in requests {
        outcomes.push(request.await.unwrap());
    }

    let queued: Vec<AnalysisId> = outcomes
        .iter()
        .filter_map(|outcome| match outcome {
            Submitted::Queued(id) => Some(*id),
            _ => None,
        })
        .collect();
    assert_eq!(queued.len(), 1, "{outcomes:?}");
    for outcome in &outcomes {
        assert!(
            matches!(outcome, Submitted::Queued(id) | Submitted::Joined(id) if *id == queued[0])
        );
    }
    assert_eq!(rows(&pool).await, 1);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn analyses_run_in_the_order_they_came(pool: PgPool) {
    let names = ["harbor", "dock", "pier"];
    let github = github(&names).await;
    let probe = Arc::new(Probe::default());
    let analyze = slow_analysis(Duration::ZERO, &probe);
    let queue = Queue::with_analyze(pool.clone(), github.client(None), config(1), analyze);

    let mut ids = Vec::new();
    for name in names {
        ids.push(queued(&queue, name).await);
    }
    let running = queue.start();
    for id in ids {
        wait_for(&queue, id, State::Done).await;
    }
    assert_eq!(*probe.started.lock().unwrap(), names);
    running.stop().await;
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn no_more_analyses_run_at_once_than_there_are_workers(pool: PgPool) {
    let names = ["harbor", "dock", "pier", "quay"];
    let github = github(&names).await;
    let probe = Arc::new(Probe::default());
    let analyze = slow_analysis(Duration::from_millis(200), &probe);
    let queue = Queue::with_analyze(pool.clone(), github.client(None), config(2), analyze);
    let running = queue.start();

    let mut ids = Vec::new();
    for name in names {
        ids.push(queued(&queue, name).await);
    }
    for id in ids {
        wait_for(&queue, id, State::Done).await;
    }
    assert_eq!(probe.most.load(Ordering::SeqCst), 2);
    running.stop().await;
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_queued_analysis_can_be_cancelled_and_others_move_up(pool: PgPool) {
    let names = ["harbor", "dock", "pier"];
    let github = github(&names).await;
    let queue = Queue::new(pool.clone(), github.client(None), config(0));
    let mut ids = Vec::new();
    for name in names {
        ids.push(queued(&queue, name).await);
    }
    for (rank, id) in (1..).zip(&ids) {
        assert_eq!(queue.position(*id).await.unwrap(), Some(rank));
    }

    assert!(queue.cancel(ids[0]).await.unwrap());
    assert_eq!(get(&queue, ids[0]).await.state, State::Cancelled);
    assert_eq!(queue.position(ids[0]).await.unwrap(), None);
    assert_eq!(queue.position(ids[1]).await.unwrap(), Some(1));
    assert!(!queue.cancel(ids[0]).await.unwrap());

    // A cancelled commit can be asked for again.
    let (_, again) = queue.submit(&repo("harbor")).await.unwrap();
    assert!(matches!(again, Submitted::Queued(id) if id != ids[0]));
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_building_analysis_cannot_be_cancelled(pool: PgPool) {
    let github = github(&["harbor"]).await;
    let probe = Arc::new(Probe::default());
    let analyze = slow_analysis(Duration::from_millis(500), &probe);
    let queue = Queue::with_analyze(pool.clone(), github.client(None), config(1), analyze);
    let running = queue.start();

    let id = queued(&queue, "harbor").await;
    wait_for(&queue, id, State::Building).await;
    assert!(!queue.cancel(id).await.unwrap());
    assert_eq!(queue.position(id).await.unwrap(), None);
    wait_for(&queue, id, State::Done).await;
    running.stop().await;
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_running_analysis_reports_its_progress(pool: PgPool) {
    let github = github(&["harbor"]).await;
    let probe = Arc::new(Probe::default());
    let analyze = slow_analysis(Duration::from_millis(500), &probe);
    let queue = Queue::with_analyze(pool.clone(), github.client(None), config(1), analyze);
    let running = queue.start();

    let id = queued(&queue, "harbor").await;
    assert!(queue.watch(id).is_none());
    for _ in 0..500 {
        if get(&queue, id).await.stage == Some(Stage::Analyzing) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let mut watched = queue.watch(id).unwrap();
    let live = *watched
        .wait_for(|live| live.islands.is_some())
        .await
        .unwrap();
    assert_eq!(live.stage, Some(Stage::Analyzing));
    assert_eq!(live.step, Some(Step::Mapping));
    assert_eq!(live.kept_files, 2);
    assert!(live.downloaded_bytes > 0);
    // The fake GitHub gives the archive's length.
    assert_eq!(live.total_bytes, Some(live.downloaded_bytes));
    assert!(live.files_to_parse.is_some_and(|total| total > 0));
    assert_eq!(Some(live.parsed_files), live.files_to_parse);
    assert_eq!(Some(live.resolved_imports), live.imports_to_resolve);
    assert_eq!(live.github_resumes_at, None);

    wait_for(&queue, id, State::Done).await;
    assert!(queue.watch(id).is_none());
    running.stop().await;
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_failed_download_ends_with_its_code(pool: PgPool) {
    let github = github(&["harbor"]).await;
    let mut config = config(1);
    config.guards = fixed(
        Limits {
            archive_bytes: 10,
            ..Limits::default()
        },
        Duration::from_secs(180),
    );
    let queue = Queue::new(pool.clone(), github.client(None), config);
    let running = queue.start();

    let id = queued(&queue, "harbor").await;
    let failed = wait_for(&queue, id, State::Failed).await;
    assert_eq!(failed.failure, Some(Failure::ArchiveTooLarge));
    assert!(!results::exists(&pool, &repo("harbor"), SHA).await.unwrap());
    // Stopped while downloading, before anything was counted.
    let report = report(&pool, id).await.unwrap();
    assert_eq!(steps(&report), [(Phase::Downloading, false)]);
    assert_eq!(report.limits.archive_bytes, 10);
    assert_eq!(report.files, None);
    assert_eq!(report.sizes.archive, None);
    running.stop().await;
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_repository_gone_before_its_turn_is_not_found(pool: PgPool) {
    let github = github(&["harbor"]).await;
    let queue = Queue::new(pool.clone(), github.client(None), config(1));
    let id = queued(&queue, "harbor").await;
    github.on(
        &format!("/acme/harbor/tar.gz/{SHA}"),
        [Reply::text(404, "Not Found")],
    );

    let running = queue.start();
    let failed = wait_for(&queue, id, State::Failed).await;
    assert_eq!(failed.failure, Some(Failure::NotFound));
    running.stop().await;
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn an_analysis_past_its_time_fails_and_holds_its_worker(pool: PgPool) {
    let github = github(&["harbor", "dock"]).await;
    let probe = Arc::new(Probe::default());
    let analyze = slow_analysis(Duration::from_millis(600), &probe);
    let mut config = config(1);
    config.guards = fixed(Limits::default(), Duration::from_millis(100));
    let queue = Queue::with_analyze(pool.clone(), github.client(None), config, analyze);
    let running = queue.start();

    let first = queued(&queue, "harbor").await;
    let second = queued(&queue, "dock").await;
    let failed = wait_for(&queue, first, State::Failed).await;
    assert_eq!(failed.failure, Some(Failure::AnalysisTimeout));
    // The step it was in when its time ran out is left open.
    let stopped = report(&pool, first).await.unwrap();
    assert!(stopped.steps.len() > 2, "{stopped:?}");
    assert_eq!(stopped.steps.last().unwrap().end_ms, None);
    assert!(stopped.files.is_some());
    // The first computation still runs: the second has not started.
    assert_eq!(get(&queue, second).await.state, State::Queued);

    wait_for(&queue, second, State::Failed).await;
    assert_eq!(probe.most.load(Ordering::SeqCst), 1);
    assert!(!results::exists(&pool, &repo("harbor"), SHA).await.unwrap());
    running.stop().await;
}

/// Makes an analysis look like a run whose instance died: building, with
/// its last sign of life long ago.
async fn go_silent(pool: &PgPool, id: AnalysisId, attempts: i32) {
    sqlx::query(
        r#"UPDATE analyses SET state = 'building', stage = 'downloading', attempts = $2,
           heartbeat_at = now() - interval '1 hour',
           report = '{"limits":{"archiveBytes":1,"unpackedBytes":1,"keptBytes":1,"keptFiles":1},"steps":[{"step":"downloading","startMs":0,"endMs":null}],"sizes":{}}'
           WHERE id = $1"#,
    )
    .bind(id.0)
    .bind(attempts)
    .execute(pool)
    .await
    .unwrap();
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_silent_analysis_is_queued_again_then_interrupted(pool: PgPool) {
    let github = github(&["harbor"]).await;
    // No worker: only the watch over silent analyses runs.
    let queue = Queue::new(pool.clone(), github.client(None), config(0));
    let id = queued(&queue, "harbor").await;
    let running = queue.start();

    go_silent(&pool, id, 1).await;
    let requeued = wait_for(&queue, id, State::Queued).await;
    assert_eq!(requeued.stage, None);
    assert_eq!(requeued.attempts, 1);
    assert_eq!(report(&pool, id).await, None);

    go_silent(&pool, id, 2).await;
    let failed = wait_for(&queue, id, State::Failed).await;
    assert_eq!(failed.failure, Some(Failure::Interrupted));
    // Interrupted for good: its report says where it stopped.
    let stopped = report(&pool, id).await.unwrap();
    assert_eq!(stopped.steps.last().unwrap().step, Phase::Downloading);
    running.stop().await;
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_live_analysis_is_not_taken_back(pool: PgPool) {
    let github = github(&["harbor"]).await;
    let probe = Arc::new(Probe::default());
    // Longer than the silence allowed: only its heartbeats keep it.
    let analyze = slow_analysis(Duration::from_millis(800), &probe);
    let queue = Queue::with_analyze(pool.clone(), github.client(None), config(1), analyze);
    let running = queue.start();

    let id = queued(&queue, "harbor").await;
    let done = wait_for(&queue, id, State::Done).await;
    assert_eq!(done.attempts, 1);
    assert_eq!(probe.started.lock().unwrap().len(), 1);
    running.stop().await;
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_clean_stop_queues_the_running_analysis_again(pool: PgPool) {
    let github = github(&["harbor"]).await;
    let probe = Arc::new(Probe::default());
    let analyze = slow_analysis(Duration::from_millis(500), &probe);
    let queue = Queue::with_analyze(pool.clone(), github.client(None), config(1), analyze);
    let running = queue.start();

    let id = queued(&queue, "harbor").await;
    wait_for(&queue, id, State::Building).await;
    running.stop().await;

    let analysis = get(&queue, id).await;
    assert_eq!(analysis.state, State::Queued);
    assert_eq!(analysis.attempts, 0);
    // The run cut short tells nothing of the next one.
    assert_eq!(report(&pool, id).await, None);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn an_analysis_asked_of_a_newer_analyzer_is_left_to_it(pool: PgPool) {
    let github = github(&["harbor", "dock"]).await;
    let queue = Queue::new(pool.clone(), github.client(None), config(1));
    let newer = queued(&queue, "harbor").await;
    let older = queued(&queue, "dock").await;
    for (id, version) in [(newer, "999.0.0"), (older, "0.0.1")] {
        sqlx::query("UPDATE analyses SET analyzer_version = $2 WHERE id = $1")
            .bind(id.0)
            .bind(version)
            .execute(&pool)
            .await
            .unwrap();
    }

    let running = queue.start();
    let done = wait_for(&queue, older, State::Done).await;
    assert_eq!(done.analyzer_version, analyzer::ANALYZER_VERSION);
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(get(&queue, newer).await.state, State::Queued);
    running.stop().await;
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn the_number_of_workers_is_a_setting(pool: PgPool) {
    assert_eq!(settings::read(&pool).await.unwrap().parallel(), 2);
    for (value, workers) in [("5", 5), ("0", 1), ("100", 8), ("2.7", 2), (r#""x""#, 2)] {
        sqlx::query("UPDATE settings SET value = $1::jsonb WHERE key = 'analyses_parallel'")
            .bind(value)
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(
            settings::read(&pool).await.unwrap().parallel(),
            workers,
            "{value}"
        );
    }
}

/// Waits until the analysis is at `stage`, for 10 s at most.
async fn wait_for_stage(queue: &Queue, id: AnalysisId, stage: Stage) {
    for _ in 0..1000 {
        if get(queue, id).await.stage == Some(stage) {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("never at {stage:?}: {:?}", get(queue, id).await);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_run_taken_back_keeps_its_worker_until_its_computation_ends(pool: PgPool) {
    let github = github(&["harbor"]).await;
    let probe = Arc::new(Probe::default());
    let analyze = slow_analysis(Duration::from_millis(600), &probe);
    let queue = Queue::with_analyze(pool.clone(), github.client(None), config(1), analyze);
    let running = queue.start();

    let id = queued(&queue, "harbor").await;
    wait_for_stage(&queue, id, Stage::Analyzing).await;
    // As another instance does when this one seems dead.
    sqlx::query(
        "UPDATE analyses SET state = 'queued', stage = NULL, heartbeat_at = NULL WHERE id = $1",
    )
    .bind(id.0)
    .execute(&pool)
    .await
    .unwrap();

    let done = wait_for(&queue, id, State::Done).await;
    assert_eq!(done.attempts, 2);
    assert_eq!(probe.started.lock().unwrap().len(), 2);
    assert_eq!(probe.most.load(Ordering::SeqCst), 1);
    running.stop().await;
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_commit_stored_meanwhile_is_not_analyzed_again(pool: PgPool) {
    let github = github(&["harbor"]).await;
    let probe = Arc::new(Probe::default());
    let analyze = slow_analysis(Duration::ZERO, &probe);
    let queue = Queue::with_analyze(pool.clone(), github.client(None), config(1), analyze);
    let id = queued(&queue, "harbor").await;
    // Stored by another run after this request was queued.
    let mut result: model::AnalysisResult = serde_json::from_str(include_str!(
        "../../../web/src/data/generated/sample-result.json"
    ))
    .unwrap();
    result.repo.owner = "acme".to_owned();
    result.repo.name = "harbor".to_owned();
    result.sha = SHA.to_owned();
    result.analyzer_version = analyzer::ANALYZER_VERSION.to_owned();
    let encoded = results::encode(&result).unwrap();
    results::save(&pool, &encoded, results::Dates::default())
        .await
        .unwrap();

    let running = queue.start();
    wait_for(&queue, id, State::Done).await;
    assert!(probe.started.lock().unwrap().is_empty());
    // Nothing ran: no steps to tell, rather than a download that never ends.
    assert_eq!(report(&pool, id).await, None);
    running.stop().await;
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn an_older_analyzer_asking_again_lowers_the_version_asked_for(pool: PgPool) {
    let github = github(&["harbor"]).await;
    let queue = Queue::new(pool.clone(), github.client(None), config(1));
    let id = queued(&queue, "harbor").await;
    // Queued by a newer analyzer that was rolled back since.
    sqlx::query("UPDATE analyses SET analyzer_version = '999.0.0' WHERE id = $1")
        .bind(id.0)
        .execute(&pool)
        .await
        .unwrap();

    let (_, again) = queue.submit(&repo("harbor")).await.unwrap();
    assert_eq!(again, Submitted::Joined(id));
    assert_eq!(rows(&pool).await, 1);
    let running = queue.start();
    let done = wait_for(&queue, id, State::Done).await;
    assert_eq!(done.analyzer_version, analyzer::ANALYZER_VERSION);
    running.stop().await;
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_panicking_analysis_fails_and_the_worker_goes_on(pool: PgPool) {
    let github = github(&["harbor", "dock"]).await;
    let analyze: Analyze = Arc::new(|repo, sha, files, ignored, _| {
        assert!(repo.name != "harbor", "the analyzer broke");
        analyzer::analyze(repo, sha, files, ignored)
    });
    let queue = Queue::with_analyze(pool.clone(), github.client(None), config(1), analyze);
    let running = queue.start();

    let broken = queued(&queue, "harbor").await;
    let fine = queued(&queue, "dock").await;
    let failed = wait_for(&queue, broken, State::Failed).await;
    assert_eq!(failed.failure, Some(Failure::Internal));
    wait_for(&queue, fine, State::Done).await;
    running.stop().await;
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_stop_does_not_wait_for_a_computation_past_its_time(pool: PgPool) {
    let github = github(&["harbor"]).await;
    let probe = Arc::new(Probe::default());
    let analyze = slow_analysis(Duration::from_secs(3), &probe);
    let mut config = config(1);
    config.guards = fixed(Limits::default(), Duration::from_millis(50));
    let queue = Queue::with_analyze(pool.clone(), github.client(None), config, analyze);
    let running = queue.start();

    let id = queued(&queue, "harbor").await;
    wait_for(&queue, id, State::Failed).await;
    let started = std::time::Instant::now();
    running.stop().await;
    assert!(
        started.elapsed() < Duration::from_secs(1),
        "{:?}",
        started.elapsed()
    );
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn two_instances_run_each_analysis_once(pool: PgPool) {
    let names = ["harbor", "dock", "pier", "quay", "jetty", "wharf"];
    let github = github(&names).await;
    let probe = Arc::new(Probe::default());
    let instances: Vec<Queue> = (0..2)
        .map(|_| {
            let analyze = slow_analysis(Duration::from_millis(50), &probe);
            Queue::with_analyze(pool.clone(), github.client(None), config(2), analyze)
        })
        .collect();
    let mut ids = Vec::new();
    for (n, name) in names.iter().enumerate() {
        ids.push(queued(&instances[n % 2], name).await);
    }
    let running: Vec<_> = instances.iter().map(Queue::start).collect();

    for id in ids {
        let done = wait_for(&instances[0], id, State::Done).await;
        assert_eq!(done.attempts, 1);
    }
    let mut started = probe.started.lock().unwrap().clone();
    started.sort();
    let mut expected: Vec<String> = names.iter().map(|name| (*name).to_owned()).collect();
    expected.sort();
    assert_eq!(started, expected);
    for queue in running {
        queue.stop().await;
    }
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn the_queue_says_when_it_changes_and_when_it_closes(pool: PgPool) {
    let github = github(&["harbor", "dock"]).await;
    let mut config = config(1);
    config.followers = 1;
    let queue = Queue::new(pool.clone(), github.client(None), config);
    let mut changes = queue.changes();
    let closing = queue.closing();

    let id = queued(&queue, "harbor").await;
    assert!(changes.has_changed().unwrap());
    changes.borrow_and_update();
    assert!(queue.cancel(id).await.unwrap());
    assert!(changes.has_changed().unwrap());
    changes.borrow_and_update();

    // Taken, moved from stage to stage, then ended.
    let running = queue.start();
    let id = queued(&queue, "dock").await;
    let mut seen = 0;
    while get(&queue, id).await.state != State::Done {
        if tokio::time::timeout(Duration::from_secs(10), changes.changed())
            .await
            .is_ok()
        {
            seen += 1;
        }
    }
    assert!(seen >= 3, "{seen} changes seen");

    let follower = queue.follower();
    assert!(follower.is_some());
    assert!(queue.follower().is_none());
    drop(follower);
    assert!(queue.follower().is_some());

    assert!(!*closing.borrow());
    running.stop().await;
    assert!(*closing.borrow());
    // Started again, it is open again.
    let running = queue.start();
    assert!(!*closing.borrow());
    running.stop().await;
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_reading_gives_the_rank_with_the_state(pool: PgPool) {
    let github = github(&["harbor", "dock"]).await;
    let queue = Queue::new(pool.clone(), github.client(None), config(1));
    let first = queued(&queue, "harbor").await;
    let second = queued(&queue, "dock").await;

    let reading = queue.read(second).await.unwrap().unwrap();
    assert_eq!(reading.analysis.state, State::Queued);
    assert_eq!(reading.position, Some(2));
    assert!(queue.cancel(first).await.unwrap());
    let reading = queue.read(first).await.unwrap().unwrap();
    assert_eq!(
        (reading.analysis.state, reading.position),
        (State::Cancelled, None)
    );
    assert_eq!(queue.read(second).await.unwrap().unwrap().position, Some(1));
    assert!(queue.read(AnalysisId(404)).await.unwrap().is_none());
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_run_past_its_time_drops_its_live_progress_at_once(pool: PgPool) {
    let github = github(&["harbor"]).await;
    let probe = Arc::new(Probe::default());
    let analyze = slow_analysis(Duration::from_secs(3), &probe);
    let mut config = config(1);
    config.guards = fixed(Limits::default(), Duration::from_millis(300));
    let queue = Queue::with_analyze(pool.clone(), github.client(None), config, analyze);
    let running = queue.start();

    let id = queued(&queue, "harbor").await;
    let mut watched = None;
    for _ in 0..500 {
        watched = queue.watch(id);
        if watched.is_some() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    let mut watched = watched.unwrap();
    wait_for(&queue, id, State::Failed).await;
    // The computation sleeps on for seconds: its progress is gone already.
    let closed = tokio::time::timeout(Duration::from_millis(500), async {
        while watched.changed().await.is_ok() {}
    })
    .await;
    assert!(closed.is_ok(), "the live progress outlived its run");
    assert!(queue.watch(id).is_none());
    assert_eq!(probe.running.load(Ordering::SeqCst), 1);
    running.stop().await;
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn followers_woken_together_share_one_reading(pool: PgPool) {
    let github = github(&["harbor"]).await;
    let queue = Queue::new(pool.clone(), github.client(None), config(0));
    let id = queued(&queue, "harbor").await;
    let readers: Vec<_> = (0..50).map(|_| queue.shared_reading(id)).collect();

    let woken = tokio::time::Instant::now();
    let readings =
        futures_util::future::join_all(readers.iter().map(|reader| reader.read(woken))).await;
    let first = readings[0].as_ref().unwrap().as_ref().unwrap();
    assert_eq!(first.position, Some(1));
    for reading in &readings {
        assert!(Arc::ptr_eq(
            first,
            reading.as_ref().unwrap().as_ref().unwrap()
        ));
    }

    // A reading older than what a follower asks for is read again.
    assert!(queue.cancel(id).await.unwrap());
    let again = readers[0]
        .read(tokio::time::Instant::now())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(again.analysis.state, State::Cancelled);
}

async fn set(pool: &PgPool, key: &str, value: &str) {
    sqlx::query("UPDATE settings SET value = $2::jsonb WHERE key = $1")
        .bind(key)
        .bind(value)
        .execute(pool)
        .await
        .unwrap();
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn the_setting_says_how_many_analyses_run_at_once(pool: PgPool) {
    let names = ["harbor", "dock", "pier", "quay", "skiff", "wharf"];
    let github = github(&names).await;
    let probe = Arc::new(Probe::default());
    let analyze = slow_analysis(Duration::from_millis(300), &probe);
    // Workers to spare: the setting decides, without a restart.
    let queue = Queue::with_analyze(pool.clone(), github.client(None), config(8), analyze);
    let running = queue.start();

    set(&pool, "analyses_parallel", "1").await;
    let mut ids = Vec::new();
    for name in &names[..3] {
        ids.push(queued(&queue, name).await);
    }
    for id in ids.drain(..) {
        wait_for(&queue, id, State::Done).await;
    }
    assert_eq!(probe.most.load(Ordering::SeqCst), 1);

    set(&pool, "analyses_parallel", "3").await;
    for name in &names[3..] {
        ids.push(queued(&queue, name).await);
    }
    for id in ids {
        wait_for(&queue, id, State::Done).await;
    }
    assert_eq!(probe.most.load(Ordering::SeqCst), 3);
    running.stop().await;
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn new_guards_apply_to_the_next_analyses_and_a_failure_keeps_its_limit(pool: PgPool) {
    let github = github(&["harbor", "dock"]).await;
    let files: Vec<(String, Vec<u8>)> = (0..101)
        .map(|n| {
            (
                format!("src/file{n:03}.ts"),
                format!("export const n{n} = {n};\n").into_bytes(),
            )
        })
        .collect();
    let files: Vec<(&str, &[u8])> = files
        .iter()
        .map(|(path, content)| (path.as_str(), content.as_slice()))
        .collect();
    let archive = tarball(&files);
    github.on(
        &format!("/acme/harbor/tar.gz/{SHA}"),
        [Reply::SlowArchive(
            archive.clone(),
            Duration::from_millis(30),
        )],
    );
    github.on(
        &format!("/acme/dock/tar.gz/{SHA}"),
        [Reply::Archive(archive)],
    );
    let queue = Queue::new(pool.clone(), github.client(None), config(1));
    let running = queue.start();

    // Taken with 50,000 files allowed: a lower limit set meanwhile is for
    // the next ones.
    let harbor = queued(&queue, "harbor").await;
    wait_for_stage(&queue, harbor, Stage::Downloading).await;
    set(&pool, "max_files", "100").await;
    wait_for(&queue, harbor, State::Done).await;

    let dock = queued(&queue, "dock").await;
    let failed = wait_for(&queue, dock, State::Failed).await;
    assert_eq!(failed.failure, Some(Failure::TooManyFiles));
    assert_eq!(failed.failure_limit, Some(100));

    // Its message keeps the limit it went over.
    set(&pool, "max_files", "200").await;
    assert_eq!(get(&queue, dock).await.failure_limit, Some(100));
    running.stop().await;
}

/// Keeps a processor busy for `time` of this thread's processor time,
/// however busy the machine is.
fn spin(time: Duration) {
    let start = cpu_time::ThreadTime::now();
    let mut turns = 0u64;
    while start.elapsed() < time {
        turns = std::hint::black_box(turns.wrapping_add(1));
    }
}

/// The real analysis, after two parallel parts of `time` each that keep
/// a processor busy.
fn busy_analysis(time: Duration) -> Analyze {
    Arc::new(move |repo, sha, files, ignored, on_step| {
        rayon::join(|| spin(time), || spin(time));
        analyzer::analyze_with_progress(repo, sha, files, ignored, on_step)
    })
}

async fn cpu_ms(pool: &PgPool, id: AnalysisId) -> i64 {
    sqlx::query_scalar("SELECT cpu_ms FROM analyses WHERE id = $1")
        .bind(id.0)
        .fetch_one(pool)
        .await
        .unwrap()
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn an_analysis_keeps_the_processor_time_of_all_its_threads(pool: PgPool) {
    let github = github(&["harbor"]).await;
    let analyze = busy_analysis(Duration::from_millis(150));
    let queue = Queue::with_analyze(pool.clone(), github.client(None), config(1), analyze);
    let running = queue.start();

    let id = queued(&queue, "harbor").await;
    wait_for(&queue, id, State::Done).await;
    // Two parts of 150 ms, whichever threads ran them.
    let cpu = cpu_ms(&pool, id).await;
    assert!(cpu >= 250, "{cpu} ms");
    running.stop().await;
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn an_analysis_past_its_time_keeps_the_time_it_went_on_taking(pool: PgPool) {
    let github = github(&["harbor"]).await;
    let analyze = busy_analysis(Duration::from_millis(400));
    let mut config = config(1);
    config.guards = fixed(Limits::default(), Duration::from_millis(100));
    let queue = Queue::with_analyze(pool.clone(), github.client(None), config, analyze);
    let running = queue.start();

    let id = queued(&queue, "harbor").await;
    wait_for(&queue, id, State::Failed).await;
    for _ in 0..250 {
        if cpu_ms(&pool, id).await >= 700 {
            running.stop().await;
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("only {} ms recorded", cpu_ms(&pool, id).await);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn an_admin_s_cancel_drops_a_building_analysis_and_keeps_its_time(pool: PgPool) {
    let github = github(&["harbor"]).await;
    let analyze = busy_analysis(Duration::from_millis(400));
    let queue = Queue::with_analyze(pool.clone(), github.client(None), config(1), analyze);
    let running = queue.start();
    let admin: i64 = sqlx::query_scalar(
        "INSERT INTO users (github_id, login) VALUES (1001, 'harbor-admin') RETURNING id",
    )
    .fetch_one(&pool)
    .await
    .unwrap();

    let id = queued(&queue, "harbor").await;
    wait_for_stage(&queue, id, Stage::Analyzing).await;
    let actor = Person {
        id: admin,
        login: "harbor-admin",
    };
    let cancelled = admin_analyses::cancel(&pool, actor, id).await.unwrap();
    assert!(matches!(cancelled, Acted::Done(_)), "{cancelled:?}");
    queue.changed();

    // Its computation ends, unwritten but for the time it took.
    for _ in 0..250 {
        if cpu_ms(&pool, id).await >= 700 {
            let analysis = get(&queue, id).await;
            assert_eq!(analysis.state, State::Cancelled);
            assert_eq!(analysis.cancelled_by, Some(Canceller::Admin));
            assert_eq!(analysis.cost, 0);
            assert!(!results::exists(&pool, &repo("harbor"), SHA).await.unwrap());
            // Its report stops at the step the cancel came in.
            let report = report(&pool, id).await.unwrap();
            assert_eq!(report.steps.last().unwrap().step, Phase::Parsing);
            assert_eq!(report.steps.last().unwrap().end_ms, None);
            assert_eq!(report.graph, None);
            running.stop().await;
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("only {} ms recorded", cpu_ms(&pool, id).await);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_city_computed_after_an_admin_s_cancel_is_not_stored(pool: PgPool) {
    let github = github(&["harbor", "dock"]).await;
    // Held until the test lets it go, so the cancel lands while it computes.
    let (release, gate) = std::sync::mpsc::channel::<()>();
    let gate = Arc::new(Mutex::new(gate));
    let analyze: Analyze = Arc::new(move |repo, sha, files, ignored, on_step| {
        if repo.name == "harbor" {
            let _ = gate.lock().unwrap().recv();
        }
        analyzer::analyze_with_progress(repo, sha, files, ignored, on_step)
    });
    // No sign of life before the computation ends: only the end can see the cancel.
    let mut config = config(1);
    config.heartbeat_every = Duration::from_secs(30);
    config.stale_after = Duration::from_secs(300);
    let queue = Queue::with_analyze(pool.clone(), github.client(None), config, analyze);
    let running = queue.start();
    let admin: i64 = sqlx::query_scalar(
        "INSERT INTO users (github_id, login) VALUES (1001, 'harbor-admin') RETURNING id",
    )
    .fetch_one(&pool)
    .await
    .unwrap();

    let id = queued(&queue, "harbor").await;
    wait_for_stage(&queue, id, Stage::Analyzing).await;
    let actor = Person {
        id: admin,
        login: "harbor-admin",
    };
    let cancelled = admin_analyses::cancel(&pool, actor, id).await.unwrap();
    assert!(matches!(cancelled, Acted::Done(_)), "{cancelled:?}");
    release.send(()).unwrap();

    // The only worker takes the next one once the cancelled run is over.
    let next = queued(&queue, "dock").await;
    wait_for(&queue, next, State::Done).await;
    let analysis = get(&queue, id).await;
    assert_eq!(analysis.state, State::Cancelled);
    assert_eq!(analysis.cost, 0);
    assert!(!results::exists(&pool, &repo("harbor"), SHA).await.unwrap());
    running.stop().await;
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn an_admin_s_retry_costs_its_launcher_nothing_but_the_site_its_whole_cost(pool: PgPool) {
    let github = github(&["harbor"]).await;
    let queue = Queue::with_analyze(
        pool.clone(),
        github.client(None),
        config(1),
        Arc::new(analyzer::analyze_with_progress),
    );
    let running = queue.start();
    let ids: Vec<i64> = sqlx::query_scalar(
        "INSERT INTO users (github_id, login) VALUES (1001, 'harbor-admin'), (2001, 'lena-okafor')
         RETURNING id",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    let (admin, lena) = (ids[0], ids[1]);
    // Her day is used up; her failure is retried for her.
    sqlx::query("UPDATE users SET daily_quota = 0 WHERE id = $1")
        .bind(lena)
        .execute(&pool)
        .await
        .unwrap();
    let failed: i64 = sqlx::query_scalar(
        "WITH repo AS (INSERT INTO repos (owner, name) VALUES ('acme', 'harbor') RETURNING id)
         INSERT INTO analyses (repo_id, sha, committed_at, analyzer_version, state, error,
                               requested_by, cost, started_at, finished_at)
         SELECT id, $1, $2::text::timestamptz, '1', 'failed', 'internal', $3, 0, now(), now()
         FROM repo RETURNING analyses.id",
    )
    .bind(SHA)
    .bind(COMMITTED_AT)
    .bind(lena)
    .fetch_one(&pool)
    .await
    .unwrap();
    let actor = Person {
        id: admin,
        login: "harbor-admin",
    };
    let Acted::Done(admin_analyses::Retried::Queued(retry)) =
        admin_analyses::retry(&pool, actor, AnalysisId(failed))
            .await
            .unwrap()
    else {
        panic!("not queued");
    };
    queue.queued();

    let done = wait_for(&queue, AnalysisId(retry.id), State::Done).await;
    assert!(!done.charged);
    assert_eq!(done.cost, 1);
    assert!(results::exists(&pool, &repo("harbor"), SHA).await.unwrap());
    let account = server::quota::account(&pool, lena).await.unwrap().unwrap();
    assert_eq!(account.quota.left, 0);
    assert_eq!(account.quota.limit, 0);
    running.stop().await;
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_beat_while_the_city_is_stored_does_not_stall_the_run(pool: PgPool) {
    let github = github(&["harbor"]).await;
    let mut config = config(1);
    // Beats keep coming while the run holds its row to store the city.
    config.heartbeat_every = Duration::from_millis(1);
    let queue = Queue::new(pool.clone(), github.client(None), config);
    let running = queue.start();
    for _ in 0..5 {
        let id = queued(&queue, "harbor").await;
        wait_for(&queue, id, State::Done).await;
        sqlx::query("DELETE FROM results")
            .execute(&pool)
            .await
            .unwrap();
    }
    running.stop().await;
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_run_reports_each_step_and_what_it_measured(pool: PgPool) {
    let github = github(&["harbor"]).await;
    let queue = Queue::new(pool.clone(), github.client(None), config(1));
    let running = queue.start();

    let id = queued(&queue, "harbor").await;
    wait_for(&queue, id, State::Done).await;
    let report = report(&pool, id).await.unwrap();
    assert_eq!(
        steps(&report),
        [
            (Phase::Downloading, true),
            (Phase::Reading, true),
            (Phase::Parsing, true),
            (Phase::Resolving, true),
            (Phase::Mapping, true),
            (Phase::Building, true),
        ]
    );
    // One axis: each step starts where the last one ended.
    assert_eq!(report.steps[0].start_ms, 0);
    for pair in report.steps.windows(2) {
        assert_eq!(pair[0].end_ms, Some(pair[1].start_ms), "{pair:?}");
    }
    assert_eq!(report.limits.kept_files, Limits::default().kept_files);

    let sizes = report.sizes;
    assert!(sizes.archive.is_some_and(|bytes| bytes > 0));
    assert!(sizes.unpacked.is_some_and(|bytes| bytes > 0));
    assert!(sizes.kept.is_some_and(|bytes| bytes > 0));
    assert!(sizes.city.is_some_and(|bytes| bytes > 0));
    assert!(sizes.stored.is_some_and(|bytes| bytes > 0));
    let files = report.files.unwrap();
    assert_eq!((files.kept, files.read, files.parsed), (2, 2, 2));
    assert_eq!(files.not_analyzed, 0);
    let graph = report.graph.unwrap();
    assert_eq!((graph.imports, graph.resolved, graph.external), (1, 1, 0));
    assert_eq!((graph.cycles, graph.cycle_files), (0, 0));
    // `dock.ts` imports nothing.
    assert_eq!(graph.isolated, 1);
    assert!(graph.islands >= 1);

    running.stop().await;
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_run_taken_back_and_run_again_reports_its_last_run(pool: PgPool) {
    let github = github(&["harbor"]).await;
    let queue = Queue::new(pool.clone(), github.client(None), config(0));
    let id = queued(&queue, "harbor").await;
    // A first run whose instance died while mapping.
    go_silent(&pool, id, 1).await;
    sqlx::query(
        r#"UPDATE analyses SET report = '{"limits":{"archiveBytes":1,"unpackedBytes":1,"keptBytes":1,"keptFiles":1},"steps":[{"step":"mapping","startMs":0,"endMs":null}],"sizes":{}}'
           WHERE id = $1"#,
    )
    .bind(id.0)
    .execute(&pool)
    .await
    .unwrap();

    let queue = Queue::new(pool.clone(), github.client(None), config(1));
    let running = queue.start();
    let done = wait_for(&queue, id, State::Done).await;
    assert_eq!(done.attempts, 2);
    let report = report(&pool, id).await.unwrap();
    assert_eq!(report.steps[0].step, Phase::Downloading);
    assert_eq!(report.steps.len(), 6);
    assert_eq!(report.limits.kept_files, Limits::default().kept_files);
    running.stop().await;
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_step_told_again_and_again_is_written_once(pool: PgPool) {
    // Each write of a report, counted by the database itself.
    sqlx::raw_sql(
        r#"
        CREATE TABLE report_writes (n SERIAL);
        CREATE FUNCTION count_report_write() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN INSERT INTO report_writes DEFAULT VALUES; RETURN NEW; END $$;
        CREATE TRIGGER report_written AFTER UPDATE OF report ON analyses
            FOR EACH ROW EXECUTE FUNCTION count_report_write();
        "#,
    )
    .execute(&pool)
    .await
    .unwrap();
    let github = github(&["harbor"]).await;
    // The analyzer tells the step it is in with each count, many times.
    let analyze: Analyze = Arc::new(|repo, sha, files, ignored, on_step| {
        for resolved in 0..50 {
            on_step(analyzer::Step::Resolving {
                resolved,
                total: 50,
            });
            std::thread::sleep(Duration::from_millis(5));
        }
        analyzer::analyze_with_progress(repo, sha, files, ignored, on_step)
    });
    let queue = Queue::with_analyze(pool.clone(), github.client(None), config(1), analyze);
    let running = queue.start();

    let id = queued(&queue, "harbor").await;
    wait_for(&queue, id, State::Done).await;
    let writes: i64 = sqlx::query_scalar("SELECT count(*) FROM report_writes")
        .fetch_one(&pool)
        .await
        .unwrap();
    // A write per step at most, and the last word: nowhere near one per count.
    assert!(writes <= 8, "{writes} writes");
    running.stop().await;
}
