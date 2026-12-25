//! The analysis queue: a request becomes a stored city.
//!
//! The state lives in the database, so a restart picks the queue up again
//! and two instances, as during a deployment, share it. Each instance runs
//! as many workers as the settings say; each takes the oldest queued analysis,
//! downloads and reads the commit, analyzes it and stores the result. One
//! commit is analyzed once at a time: later requests join the analysis
//! under way.
//!
//! A running analysis says it is alive every few seconds. One gone silent,
//! because its instance was killed, is queued again, and fails as
//! interrupted after a few attempts. A clean stop queues its runs again at
//! once.

mod db;
mod failure;
mod readings;
pub mod report;
mod worker;

use std::collections::HashMap;
use std::convert::Infallible;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, SystemTime};

use analyzer::OnStep;
use analyzer::files::SourceFile;
use model::{AnalysisResult, Ignored, Repo};
use sqlx::{PgConnection, PgPool};
use tokio::sync::{Notify, OwnedSemaphorePermit, Semaphore, watch};
use tokio::task::JoinHandle;

use crate::github::{GithubClient, GithubError, RepoName, Snapshot};
use crate::ingest::Limits;
use crate::settings::{self, MAX_PARALLEL, Settings};
use crate::store::results::{self, StoreError};

pub use failure::{Failure, FailureFamily};
pub use readings::SharedReading;

/// Settings of the queue. The defaults are the production ones.
#[derive(Debug, Clone)]
pub struct QueueConfig {
    /// Workers of this instance; 0 runs none, which only tests do. How many
    /// of them work at once is the setting, unless the guards are fixed.
    pub workers: usize,
    pub guards: Guards,
    pub heartbeat_every: Duration,
    /// Silence after which a building analysis is taken for dead.
    pub stale_after: Duration,
    /// Runs an analysis gets before it fails as interrupted.
    pub max_attempts: i32,
    /// How often idle workers look for work queued by another instance.
    pub poll_every: Duration,
    /// How long the workers go by the settings they last read.
    pub settings_every: Duration,
    /// Progress streams this instance serves at once.
    pub followers: usize,
}

impl Default for QueueConfig {
    fn default() -> Self {
        Self {
            workers: MAX_PARALLEL,
            guards: Guards::Settings,
            heartbeat_every: Duration::from_secs(10),
            stale_after: Duration::from_secs(60),
            max_attempts: 2,
            poll_every: Duration::from_secs(2),
            settings_every: Duration::from_secs(1),
            followers: 1_000,
        }
    }
}

/// Where the guards of a run come from.
#[derive(Debug, Clone)]
pub enum Guards {
    /// The settings, read as each analysis is taken: a change applies to
    /// the next analyses, and those under way end with what they started
    /// with. The setting also says how many workers work at once.
    Settings,
    /// Fixed, below what a setting allows: tests. Every worker works.
    Fixed {
        limits: Limits,
        /// Beyond this, an analysis fails. The computation cannot be
        /// stopped, so its worker waits for it to end before taking another.
        analysis_timeout: Duration,
    },
}

/// The guards one run goes by.
#[derive(Debug, Clone)]
struct RunGuards {
    limits: Limits,
    analysis_timeout: Duration,
}

/// The analysis itself, a parameter so tests can stand in for it. It tells
/// its steps as it goes.
pub type Analyze = Arc<
    dyn Fn(Repo, String, Vec<SourceFile>, Ignored, &OnStep<'_>) -> AnalysisResult + Send + Sync,
>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct AnalysisId(pub i64);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    Queued,
    Building,
    Done,
    Failed,
    Cancelled,
}

impl State {
    pub fn code(self) -> &'static str {
        match self {
            Self::Queued => "queued",
            Self::Building => "building",
            Self::Done => "done",
            Self::Failed => "failed",
            Self::Cancelled => "cancelled",
        }
    }

    fn from_code(code: &str) -> Self {
        match code {
            "queued" => Self::Queued,
            "building" => Self::Building,
            "done" => Self::Done,
            "cancelled" => Self::Cancelled,
            _ => Self::Failed,
        }
    }

    pub fn is_over(self) -> bool {
        matches!(self, Self::Done | Self::Failed | Self::Cancelled)
    }
}

/// What a building analysis is doing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stage {
    /// Downloading and reading the archive, at once.
    Downloading,
    Analyzing,
    Storing,
}

impl Stage {
    pub fn code(self) -> &'static str {
        match self {
            Self::Downloading => "downloading",
            Self::Analyzing => "analyzing",
            Self::Storing => "storing",
        }
    }

    fn from_code(code: &str) -> Option<Self> {
        match code {
            "downloading" => Some(Self::Downloading),
            "analyzing" => Some(Self::Analyzing),
            "storing" => Some(Self::Storing),
            _ => None,
        }
    }
}

/// Who cancelled an analysis.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Canceller {
    Launcher,
    /// An admin, by cancelling it or blocking its launcher.
    Admin,
}

impl Canceller {
    pub fn code(self) -> &'static str {
        match self {
            Self::Launcher => "launcher",
            Self::Admin => "admin",
        }
    }

    fn from_code(code: &str) -> Option<Self> {
        match code {
            "launcher" => Some(Self::Launcher),
            "admin" => Some(Self::Admin),
            _ => None,
        }
    }
}

/// An analysis as the database knows it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Analysis {
    pub id: AnalysisId,
    pub repo: String,
    pub sha: String,
    pub analyzer_version: String,
    pub state: State,
    pub stage: Option<Stage>,
    pub failure: Option<Failure>,
    /// The limit the failure went over, bytes or a count, as it was then.
    pub failure_limit: Option<u64>,
    pub attempts: i32,
    /// The user who launched it; none for tools.
    pub requested_by: Option<i64>,
    /// What it costs: 1 reserved while it waits or runs, its final cost
    /// once done, 0 once failed or cancelled. Always 0 without a launcher,
    /// unless an admin launched it.
    pub cost: i32,
    /// Whether its cost counts in its launcher's quota: not for an admin's
    /// launch, which only the site's cap counts.
    pub charged: bool,
    /// Who cancelled it, once cancelled, when known.
    pub cancelled_by: Option<Canceller>,
    /// RFC 3339, UTC.
    pub queued_at: String,
    pub started_at: Option<String>,
    pub finished_at: Option<String>,
}

/// What a building analysis is doing, finer than its [`Stage`]: the
/// analysis parses, resolves imports, then maps the architecture.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Step {
    /// Downloading and reading the archive, at once.
    Downloading,
    Parsing,
    Resolving,
    Mapping,
    Storing,
}

impl Step {
    pub fn code(self) -> &'static str {
        match self {
            Self::Downloading => "downloading",
            Self::Parsing => "parsing",
            Self::Resolving => "resolving",
            Self::Mapping => "mapping",
            Self::Storing => "storing",
        }
    }
}

/// Where a running analysis stands, live, on the instance that runs it.
/// A count is 0, and a total none, until its step tells it.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Live {
    pub stage: Option<Stage>,
    pub step: Option<Step>,
    pub downloaded_bytes: u64,
    /// The archive's size, when GitHub gives it.
    pub total_bytes: Option<u64>,
    pub kept_files: u32,
    pub skipped_files: u32,
    pub parsed_files: u32,
    pub files_to_parse: Option<u32>,
    pub resolved_imports: u32,
    pub imports_to_resolve: Option<u32>,
    /// Once the architecture is mapped.
    pub islands: Option<u32>,
    /// GitHub limits our requests: the download resumes then.
    pub github_resumes_at: Option<SystemTime>,
}

/// An analysis, and its rank in the queue from 1 while it waits there.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reading {
    pub analysis: Analysis,
    pub position: Option<u64>,
}

/// What a request led to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Submitted<R = Infallible> {
    /// This commit already has a city by the running analyzer.
    Ready,
    Queued(AnalysisId),
    /// An analysis of this commit was under way: the request joins it.
    Joined(AnalysisId),
    /// Its [`Admission`] refused a new analysis.
    Refused(R),
}

/// Whether a request may queue a new analysis, and what it reserves.
/// Decided in the transaction that queues it, so two requests cannot both
/// pass a check that only one of them should.
pub trait Admission: Sync {
    /// Why a new analysis was refused.
    type Refusal: Send;

    /// The user the analysis is launched for, if any.
    fn requester(&self) -> Option<i64>;

    /// Whether its cost comes out of its requester's quota. An analysis
    /// that is not charged costs no one, but counts whole in the site's cap.
    fn charged(&self) -> bool {
        true
    }

    /// First thing in the transaction, before looking for an analysis of
    /// the commit under way: a requester's requests wait for one another
    /// here.
    fn hold(&self, conn: &mut PgConnection)
    -> impl Future<Output = Result<(), sqlx::Error>> + Send;

    /// Once no analysis of the commit is under way: the units to reserve,
    /// or why not.
    fn admit(
        &self,
        conn: &mut PgConnection,
    ) -> impl Future<Output = Result<Result<i32, Self::Refusal>, sqlx::Error>> + Send;
}

/// Admits every request, for nothing: tools such as `just analyze`.
pub struct Free;

impl Admission for Free {
    type Refusal = Infallible;

    fn requester(&self) -> Option<i64> {
        None
    }

    async fn hold(&self, _conn: &mut PgConnection) -> Result<(), sqlx::Error> {
        Ok(())
    }

    async fn admit(
        &self,
        _conn: &mut PgConnection,
    ) -> Result<Result<i32, Infallible>, sqlx::Error> {
        Ok(Ok(0))
    }
}

/// Admits every request, for no one: an admin's rebuild of a city. It
/// costs no one, but counts whole in the site's cap, as it takes the
/// processor like any other.
pub struct Rebuild;

impl Admission for Rebuild {
    type Refusal = Infallible;

    fn requester(&self) -> Option<i64> {
        None
    }

    fn charged(&self) -> bool {
        false
    }

    async fn hold(&self, _conn: &mut PgConnection) -> Result<(), sqlx::Error> {
        Ok(())
    }

    async fn admit(
        &self,
        _conn: &mut PgConnection,
    ) -> Result<Result<i32, Infallible>, sqlx::Error> {
        Ok(Ok(1))
    }
}

#[derive(Debug, thiserror::Error)]
pub enum SubmitError {
    #[error(transparent)]
    Github(#[from] GithubError),
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error(transparent)]
    Database(#[from] sqlx::Error),
}

#[derive(Clone)]
pub struct Queue {
    inner: Arc<Inner>,
}

struct Inner {
    pool: PgPool,
    github: GithubClient,
    config: QueueConfig,
    analyze: Analyze,
    /// Wakes an idle worker as soon as this instance queues an analysis.
    wake: Notify,
    live: Mutex<HashMap<AnalysisId, Arc<watch::Sender<Live>>>>,
    /// When this instance last changed the queue: an analysis queued,
    /// taken, moved to another stage, ended, cancelled or taken back.
    changes: watch::Sender<tokio::time::Instant>,
    /// True once the queue stops: progress streams end.
    closing: watch::Sender<bool>,
    followers: Arc<Semaphore>,
    readings: readings::Readings,
    /// The settings last read, and when: the workers share one reading.
    settings: Mutex<Option<(tokio::time::Instant, Settings)>>,
}

impl Inner {
    fn changed(&self) {
        self.changes.send_replace(tokio::time::Instant::now());
    }

    /// The guards of the next run, and how many analyses may run at once.
    /// Settings that cannot be read give their defaults.
    async fn guards(&self) -> (RunGuards, usize) {
        match &self.config.guards {
            Guards::Fixed {
                limits,
                analysis_timeout,
            } => (
                RunGuards {
                    limits: limits.clone(),
                    analysis_timeout: *analysis_timeout,
                },
                usize::MAX,
            ),
            Guards::Settings => {
                let settings = self.settings().await;
                (
                    RunGuards {
                        limits: settings.limits(),
                        analysis_timeout: settings.analysis_timeout(),
                    },
                    settings.parallel(),
                )
            }
        }
    }

    /// The settings, read at most once per `settings_every` for all the
    /// workers. Settings that cannot be read give their defaults.
    async fn settings(&self) -> Settings {
        let now = tokio::time::Instant::now();
        let cached = self
            .settings
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
            .filter(|(at, _)| now.duration_since(*at) < self.config.settings_every);
        if let Some((_, settings)) = cached {
            return settings;
        }
        let settings = settings::read(&self.pool).await.unwrap_or_else(|error| {
            tracing::warn!(%error, "could not read the settings, taking their defaults");
            Settings::default()
        });
        *self.settings.lock().unwrap_or_else(PoisonError::into_inner) =
            Some((now, settings.clone()));
        settings
    }
}

impl Queue {
    pub fn new(pool: PgPool, github: GithubClient, config: QueueConfig) -> Self {
        Self::with_analyze(
            pool,
            github,
            config,
            Arc::new(|repo, sha, files, ignored, on_step| {
                analyzer::analyze_with_progress(repo, sha, files, ignored, on_step)
            }),
        )
    }

    pub fn with_analyze(
        pool: PgPool,
        github: GithubClient,
        config: QueueConfig,
        analyze: Analyze,
    ) -> Self {
        let followers = Arc::new(Semaphore::new(config.followers));
        Self {
            inner: Arc::new(Inner {
                pool,
                github,
                config,
                analyze,
                wake: Notify::new(),
                live: Mutex::new(HashMap::new()),
                changes: watch::channel(tokio::time::Instant::now()).0,
                closing: watch::channel(false).0,
                followers,
                readings: readings::Readings::default(),
                settings: Mutex::new(None),
            }),
        }
    }

    /// Asks for a city of the last commit of `repo`'s default branch,
    /// admitting every request, for nothing.
    pub async fn submit(&self, repo: &RepoName) -> Result<(Snapshot, Submitted), SubmitError> {
        self.submit_as(repo, &Free).await
    }

    /// Asks for a city of the last commit of `repo`'s default branch. A
    /// stored city or an analysis under way answers without `admission`;
    /// a new analysis needs it.
    pub async fn submit_as<A: Admission>(
        &self,
        repo: &RepoName,
        admission: &A,
    ) -> Result<(Snapshot, Submitted<A::Refusal>), SubmitError> {
        let snapshot = self.inner.github.resolve(repo).await?;
        let pool = &self.inner.pool;
        loop {
            if results::exists(pool, &snapshot.repo, &snapshot.sha).await? {
                return Ok((snapshot, Submitted::Ready));
            }
            // Dropped without a commit, it lets go of everything.
            let mut tx = pool.begin().await?;
            admission.hold(&mut tx).await?;
            if let Some(id) = db::under_way(&mut tx, &snapshot).await? {
                db::join(&mut tx, id, admission.requester()).await?;
                tx.commit().await?;
                return Ok((snapshot, Submitted::Joined(id)));
            }
            // Stored since the look above, by a run that ended meanwhile:
            // free, as it was then.
            if results::exists(&mut *tx, &snapshot.repo, &snapshot.sha).await? {
                return Ok((snapshot, Submitted::Ready));
            }
            let reserve = match admission.admit(&mut tx).await? {
                Ok(reserve) => reserve,
                Err(refusal) => return Ok((snapshot, Submitted::Refused(refusal))),
            };
            let launch = db::Launch {
                requested_by: admission.requester(),
                cost: reserve,
                charged: admission.charged(),
            };
            match db::enqueue(&mut tx, &snapshot, launch).await? {
                db::Enqueued::New(id) => {
                    tx.commit().await?;
                    tracing::info!(analysis = id.0, repo = %snapshot.repo, sha = %snapshot.sha, "analysis queued");
                    self.inner.wake.notify_one();
                    self.inner.changed();
                    return Ok((snapshot, Submitted::Queued(id)));
                }
                // Queued by another request since the look above: join it,
                // and reserve nothing.
                db::Enqueued::Existing(id) => {
                    db::join(&mut tx, id, admission.requester()).await?;
                    tx.commit().await?;
                    return Ok((snapshot, Submitted::Joined(id)));
                }
                // Ended in between: done, failed or cancelled. Look again.
                db::Enqueued::Raced => {}
            }
        }
    }

    /// Tells the followers that analyses changed outside the queue, as a
    /// block that cancels some.
    pub fn changed(&self) {
        self.inner.changed();
    }

    /// Tells the workers and the followers that an analysis was queued
    /// outside the queue, as an admin's retry.
    pub fn queued(&self) {
        self.inner.wake.notify_one();
        self.inner.changed();
    }

    /// Cancels an analysis still waiting in the queue, for an admin or a
    /// tool, and gives its launcher back what it reserved. False once it has
    /// started, or ended.
    pub async fn cancel(&self, id: AnalysisId) -> Result<bool, sqlx::Error> {
        let cancelled = db::cancel(&self.inner.pool, id).await?;
        if cancelled {
            tracing::info!(analysis = id.0, "analysis cancelled");
            self.inner.changed();
        }
        Ok(cancelled)
    }

    /// Cancels an analysis still waiting in the queue for its launcher, who
    /// gets back what it reserved. False once it has started or ended, when
    /// someone else launched it, or when someone else joined it: they follow
    /// it too.
    pub async fn cancel_launched(
        &self,
        id: AnalysisId,
        launcher: i64,
    ) -> Result<bool, sqlx::Error> {
        let cancelled = db::cancel_launched(&self.inner.pool, id, launcher).await?;
        if cancelled {
            tracing::info!(analysis = id.0, "analysis cancelled by its launcher");
            self.inner.changed();
        }
        Ok(cancelled)
    }

    /// The analysis of a repository queued or building, whatever its
    /// commit: when there are several, the one building, then the one
    /// queued last.
    pub async fn under_way_in(&self, repo: &RepoName) -> Result<Option<Analysis>, sqlx::Error> {
        let found = db::under_way_in(&self.inner.pool, repo).await?;
        Ok(found.map(|(id, row)| analysis(id, row)))
    }

    /// Its rank in the queue, from 1, or nothing once it has left it.
    pub async fn position(&self, id: AnalysisId) -> Result<Option<u64>, sqlx::Error> {
        db::position(&self.inner.pool, id).await
    }

    pub async fn get(&self, id: AnalysisId) -> Result<Option<Analysis>, sqlx::Error> {
        let row = db::get(&self.inner.pool, id).await?;
        Ok(row.map(|row| analysis(id, row)))
    }

    /// An analysis and its rank in the queue, seen at the same moment.
    pub async fn read(&self, id: AnalysisId) -> Result<Option<Reading>, sqlx::Error> {
        let found = db::get_ranked(&self.inner.pool, id).await?;
        Ok(found.map(|(row, rank)| Reading {
            analysis: analysis(id, row),
            position: u64::try_from(rank).ok().filter(|&rank| rank > 0),
        }))
    }

    /// Live progress of an analysis this instance is running.
    pub fn watch(&self, id: AnalysisId) -> Option<watch::Receiver<Live>> {
        let live = self
            .inner
            .live
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        live.get(&id).map(|sender| sender.subscribe())
    }

    /// Changes this instance makes to the queue, as they happen, with when
    /// the last one happened. Another instance's changes show only in the
    /// database.
    pub fn changes(&self) -> watch::Receiver<tokio::time::Instant> {
        self.inner.changes.subscribe()
    }

    /// Becomes true once the queue stops, and the server with it.
    pub fn closing(&self) -> watch::Receiver<bool> {
        self.inner.closing.subscribe()
    }

    /// Reads `id` for a follower, sharing readings with its other followers.
    pub fn shared_reading(&self, id: AnalysisId) -> SharedReading {
        SharedReading::new(self, id)
    }

    /// A place among the progress streams this instance serves, or none
    /// when they are all taken.
    pub fn follower(&self) -> Option<OwnedSemaphorePermit> {
        Arc::clone(&self.inner.followers).try_acquire_owned().ok()
    }

    /// Starts the workers and the watch over silent analyses.
    pub fn start(&self) -> Running {
        // Open again after an earlier stop.
        self.inner.closing.send_replace(false);
        let (stop, stopped) = watch::channel(false);
        let mut tasks: Vec<JoinHandle<()>> = (0..self.inner.config.workers)
            .map(|index| tokio::spawn(worker::work(self.clone(), index, stopped.clone())))
            .collect();
        tasks.push(tokio::spawn(worker::reap(self.clone(), stopped)));
        tracing::info!(
            workers = self.inner.config.workers,
            "analysis queue started"
        );
        Running {
            queue: self.clone(),
            stop,
            tasks,
        }
    }
}

fn analysis(id: AnalysisId, row: db::Row) -> Analysis {
    Analysis {
        id,
        repo: format!("{}/{}", row.owner, row.name),
        sha: row.sha,
        analyzer_version: row.analyzer_version,
        state: State::from_code(&row.state),
        stage: row.stage.as_deref().and_then(Stage::from_code),
        failure: row.error.as_deref().map(Failure::from_code),
        failure_limit: row
            .failure_limit
            .and_then(|limit| u64::try_from(limit).ok()),
        attempts: row.attempts,
        requested_by: row.requested_by,
        cost: row.cost,
        charged: row.charged,
        cancelled_by: row.cancelled_by.as_deref().and_then(Canceller::from_code),
        queued_at: row.queued_at,
        started_at: row.started_at,
        finished_at: row.finished_at,
    }
}

/// The queue's tasks, until stopped.
pub struct Running {
    queue: Queue,
    stop: watch::Sender<bool>,
    tasks: Vec<JoinHandle<()>>,
}

impl Running {
    /// Stops taking work and queues the analyses under way again, for this
    /// or another instance to run.
    pub async fn stop(self) {
        self.queue.inner.closing.send_replace(true);
        self.stop.send_replace(true);
        for task in self.tasks {
            if let Err(error) = task.await {
                tracing::error!(%error, "an analysis queue task ended badly");
            }
        }
        tracing::info!("analysis queue stopped");
    }
}
