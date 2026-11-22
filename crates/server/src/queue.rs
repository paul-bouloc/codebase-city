//! The analysis queue: a request becomes a stored city.
//!
//! The state lives in the database, so a restart picks the queue up again
//! and two instances, as during a deployment, share it. Each instance runs
//! a bounded number of workers; each takes the oldest queued analysis,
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
mod worker;

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use analyzer::files::SourceFile;
use model::{AnalysisResult, Ignored, Repo};
use sqlx::PgPool;
use tokio::sync::{Notify, watch};
use tokio::task::JoinHandle;

use crate::github::{GithubClient, GithubError, RepoName, Snapshot};
use crate::ingest::Limits;
use crate::store::results::{self, StoreError};

pub use failure::Failure;

/// Settings of the queue. The defaults are the production ones.
#[derive(Debug, Clone)]
pub struct QueueConfig {
    /// Analyses run at once by this instance; 0 runs none, which only tools
    /// and tests do: the server takes at least 1 from its setting.
    pub workers: usize,
    pub limits: Limits,
    /// Beyond this, an analysis fails. The computation cannot be stopped,
    /// so its worker waits for it to end before taking another.
    pub analysis_timeout: Duration,
    pub heartbeat_every: Duration,
    /// Silence after which a building analysis is taken for dead.
    pub stale_after: Duration,
    /// Runs an analysis gets before it fails as interrupted.
    pub max_attempts: i32,
    /// How often idle workers look for work queued by another instance.
    pub poll_every: Duration,
}

impl Default for QueueConfig {
    fn default() -> Self {
        Self {
            workers: 2,
            limits: Limits::default(),
            analysis_timeout: Duration::from_secs(180),
            heartbeat_every: Duration::from_secs(10),
            stale_after: Duration::from_secs(60),
            max_attempts: 2,
            poll_every: Duration::from_secs(2),
        }
    }
}

/// The analysis itself, a parameter so tests can stand in for it.
pub type Analyze =
    Arc<dyn Fn(Repo, String, Vec<SourceFile>, Ignored) -> AnalysisResult + Send + Sync>;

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
    fn code(self) -> &'static str {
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
    pub attempts: i32,
}

/// Where a running analysis stands, live, on the instance that runs it.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Live {
    pub stage: Option<Stage>,
    pub downloaded_bytes: u64,
    pub kept_files: u32,
    pub skipped_files: u32,
    /// GitHub limits our requests; the download resumes after this wait.
    pub waiting_for_github: Option<Duration>,
}

/// What a request led to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Submitted {
    /// This commit already has a city by the running analyzer.
    Ready,
    Queued(AnalysisId),
    /// An analysis of this commit was under way: the request joins it.
    Joined(AnalysisId),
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
}

impl Queue {
    pub fn new(pool: PgPool, github: GithubClient, config: QueueConfig) -> Self {
        Self::with_analyze(pool, github, config, Arc::new(analyzer::analyze))
    }

    pub fn with_analyze(
        pool: PgPool,
        github: GithubClient,
        config: QueueConfig,
        analyze: Analyze,
    ) -> Self {
        Self {
            inner: Arc::new(Inner {
                pool,
                github,
                config,
                analyze,
                wake: Notify::new(),
                live: Mutex::new(HashMap::new()),
            }),
        }
    }

    /// Asks for a city of the last commit of `repo`'s default branch.
    pub async fn submit(&self, repo: &RepoName) -> Result<(Snapshot, Submitted), SubmitError> {
        let snapshot = self.inner.github.resolve(repo).await?;
        let pool = &self.inner.pool;
        loop {
            if results::exists(pool, &snapshot.repo, &snapshot.sha).await? {
                return Ok((snapshot, Submitted::Ready));
            }
            match db::enqueue(pool, &snapshot).await? {
                db::Enqueued::New(id) => {
                    tracing::info!(analysis = id.0, repo = %snapshot.repo, sha = %snapshot.sha, "analysis queued");
                    self.inner.wake.notify_one();
                    return Ok((snapshot, Submitted::Queued(id)));
                }
                db::Enqueued::Existing(id) => return Ok((snapshot, Submitted::Joined(id))),
                // Ended in between: done, failed or cancelled. Look again.
                db::Enqueued::Raced => {}
            }
        }
    }

    /// Cancels an analysis still waiting in the queue. False once it has
    /// started, or ended.
    pub async fn cancel(&self, id: AnalysisId) -> Result<bool, sqlx::Error> {
        let cancelled = db::cancel(&self.inner.pool, id).await?;
        if cancelled {
            tracing::info!(analysis = id.0, "analysis cancelled");
        }
        Ok(cancelled)
    }

    /// Its rank in the queue, from 1, or nothing once it has left it.
    pub async fn position(&self, id: AnalysisId) -> Result<Option<u64>, sqlx::Error> {
        db::position(&self.inner.pool, id).await
    }

    pub async fn get(&self, id: AnalysisId) -> Result<Option<Analysis>, sqlx::Error> {
        let row = db::get(&self.inner.pool, id).await?;
        Ok(row.map(|row| Analysis {
            id,
            repo: format!("{}/{}", row.owner, row.name),
            sha: row.sha,
            analyzer_version: row.analyzer_version,
            state: State::from_code(&row.state),
            stage: row.stage.as_deref().and_then(Stage::from_code),
            failure: row.error.as_deref().map(Failure::from_code),
            attempts: row.attempts,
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

    /// Starts the workers and the watch over silent analyses.
    pub fn start(&self) -> Running {
        let (stop, stopped) = watch::channel(false);
        let mut tasks: Vec<JoinHandle<()>> = (0..self.inner.config.workers)
            .map(|_| tokio::spawn(worker::work(self.clone(), stopped.clone())))
            .collect();
        tasks.push(tokio::spawn(worker::reap(self.clone(), stopped)));
        tracing::info!(
            workers = self.inner.config.workers,
            "analysis queue started"
        );
        Running { stop, tasks }
    }
}

/// Analyses one server runs at once, from the settings.
pub async fn parallel_setting(pool: &PgPool) -> Result<usize, sqlx::Error> {
    db::parallel_setting(pool).await
}

/// The queue's tasks, until stopped.
pub struct Running {
    stop: watch::Sender<bool>,
    tasks: Vec<JoinHandle<()>>,
}

impl Running {
    /// Stops taking work and queues the analyses under way again, for this
    /// or another instance to run.
    pub async fn stop(self) {
        self.stop.send_replace(true);
        for task in self.tasks {
            if let Err(error) = task.await {
                tracing::error!(%error, "an analysis queue task ended badly");
            }
        }
        tracing::info!("analysis queue stopped");
    }
}
