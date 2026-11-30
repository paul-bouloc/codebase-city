//! The queue's tasks: workers that run analyses one after another, and the
//! watch that takes silent analyses back.

use std::pin::pin;
use std::sync::{Arc, PoisonError};
use std::time::{Duration, Instant, SystemTime};

use model::Repo;
use tokio::sync::watch;
use tokio::time::MissedTickBehavior;

use crate::cpu::{self, Meter};
use crate::ingest::{self, OnProgress, Progress};
use crate::preview;
use crate::quota;
use crate::store::results::{self, Dates};

use super::db::{self, Claimed, End};
use super::report::{Phase, Report};
use super::{Failure, Live, Queue, RunGuards, Stage, Step};

/// How a run ended, when it ran to its end.
enum Outcome {
    /// Stored and ended, in one transaction.
    Done,
    Failed(Failure),
    /// Past its time: the computation goes on in its thread until it ends.
    TimedOut,
    /// Cancelled or taken back before its city was stored: nothing written.
    TakenBack,
}

/// Held by the thread of a computation: says it is over when the thread
/// ends, even by a panic.
struct Computing(Arc<watch::Sender<bool>>);

impl Drop for Computing {
    fn drop(&mut self) {
        self.0.send_replace(false);
    }
}

/// Takes analyses one at a time until stopped. Worker `index`, from 0,
/// works while the settings let that many analyses run at once: lowered,
/// the workers past it end their run, then wait.
pub async fn work(queue: Queue, index: usize, mut stopped: watch::Receiver<bool>) {
    while running(&stopped) {
        let (guards, parallel) = queue.inner.guards().await;
        if index >= parallel {
            // Not woken with the others: a wake is for a worker that works.
            tokio::select! {
                () = tokio::time::sleep(queue.inner.config.poll_every) => {}
                () = until_stopped(&mut stopped) => {}
            }
            continue;
        }
        match db::claim(&queue.inner.pool, &Report::start(&guards.limits)).await {
            Ok(Some(job)) => run(&queue, job, &guards, parallel, &mut stopped).await,
            Ok(None) => idle(&queue, &mut stopped).await,
            Err(error) => {
                tracing::warn!(%error, "could not look for queued analyses");
                idle(&queue, &mut stopped).await;
            }
        }
    }
}

/// Resolves once stopped, or dropped without a stop.
async fn until_stopped(stopped: &mut watch::Receiver<bool>) {
    // Drops the borrow it returns, which cannot be held across an await.
    let _ = stopped.wait_for(|&stop| stop).await;
}

/// Neither stopped nor dropped without a stop.
fn running(stopped: &watch::Receiver<bool>) -> bool {
    let stop = *stopped.borrow();
    !stop && stopped.has_changed().is_ok()
}

/// Waits for an analysis queued here, or the next look at the database.
async fn idle(queue: &Queue, stopped: &mut watch::Receiver<bool>) {
    tokio::select! {
        () = queue.inner.wake.notified() => {}
        () = tokio::time::sleep(queue.inner.config.poll_every) => {}
        () = until_stopped(stopped) => {}
    }
}

/// Runs one analysis, among at most `parallel` on this instance.
async fn run(
    queue: &Queue,
    job: Claimed,
    guards: &RunGuards,
    parallel: usize,
    stopped: &mut watch::Receiver<bool>,
) {
    let inner = &queue.inner;
    tracing::info!(
        analysis = job.id.0,
        repo = %job.repo,
        sha = %job.sha,
        attempt = job.attempt,
        "analysis started"
    );
    // Stored meanwhile: by a run that ended as this request came in, or
    // whose end could not be written.
    match results::exists(&inner.pool, &job.repo, &job.sha).await {
        Ok(true) => {
            finish(queue, &job, End::Done(None), &Meter::default(), None).await;
            return;
        }
        Ok(false) => {}
        Err(error) => {
            tracing::warn!(analysis = job.id.0, %error, "could not look for a stored result")
        }
    }
    let live = Arc::new(
        watch::channel(Live {
            stage: Some(Stage::Downloading),
            step: Some(Step::Downloading),
            ..Live::default()
        })
        .0,
    );
    inner
        .live
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .insert(job.id, Arc::clone(&live));
    // Taken: its followers see it with its live progress at once.
    inner.changed();
    let clock = Clock(Instant::now());
    let report = Arc::new(watch::channel(Report::start(&guards.limits)).0);
    let writer = write_reports(queue, &job, &report);

    // True while the computation's thread runs, which may outlive the run.
    let (computing, mut computed) = watch::channel(false);
    let computing = Arc::new(computing);
    let meter = Meter::default();
    let mut stopping = false;
    let outcome = {
        let run = Run {
            job: &job,
            guards,
            parallel,
            live: &live,
            report: &report,
            clock,
            computing: &computing,
            meter: &meter,
        };
        let mut perform = pin!(perform(queue, run));
        let mut beat = tokio::time::interval(inner.config.heartbeat_every);
        beat.set_missed_tick_behavior(MissedTickBehavior::Delay);
        // The claim was the first sign of life.
        beat.tick().await;
        loop {
            tokio::select! {
                // A run that just ended wins over a stop, so it is not
                // queued again with its result stored.
                biased;
                outcome = &mut perform => break Some(outcome),
                _ = beat.tick() => match db::heartbeat(&inner.pool, &job).await {
                    Ok(true) => {}
                    Ok(false) => {
                        tracing::warn!(analysis = job.id.0, "analysis taken back while running, dropped");
                        break None;
                    }
                    Err(error) => tracing::warn!(analysis = job.id.0, %error, "could not say the analysis is alive"),
                },
                () = until_stopped(stopped) => {
                    stopping = true;
                    match db::release(&inner.pool, &job).await {
                        Ok(true) => {
                            tracing::info!(analysis = job.id.0, "analysis queued again on stop");
                            inner.changed();
                        }
                        Ok(false) => tracing::warn!(analysis = job.id.0, "analysis taken back before the stop"),
                        // It goes silent, and another instance takes it back.
                        Err(error) => tracing::warn!(analysis = job.id.0, %error, "could not queue the analysis again on stop"),
                    }
                    break None;
                }
            }
        }
    };

    let ended = match outcome {
        Some(Outcome::Done) => {
            tracing::info!(analysis = job.id.0, repo = %job.repo, "analysis done");
            inner.changed();
            true
        }
        Some(Outcome::Failed(failure)) => {
            let limit = failure.limit(&guards.limits);
            let last = report.borrow().clone();
            finish(
                queue,
                &job,
                End::Failed(failure.code(), limit),
                &meter,
                Some(&last),
            )
            .await
        }
        Some(Outcome::TimedOut) => {
            let last = report.borrow().clone();
            finish(
                queue,
                &job,
                End::Failed(Failure::AnalysisTimeout.code(), None),
                &meter,
                Some(&last),
            )
            .await
        }
        Some(Outcome::TakenBack) | None => false,
    };
    // Past its time, or taken back: cancelled, or queued again elsewhere. Its
    // computation's time is recorded once it ends.
    let unfinished = !ended || matches!(outcome, Some(Outcome::TimedOut));
    // The run is over, though its computation may go on: what it still
    // counts is no one's progress. Followers see the channel close.
    {
        let mut runs = inner.live.lock().unwrap_or_else(PoisonError::into_inner);
        // Another worker may run this analysis again by now, with its own
        // entry.
        if runs
            .get(&job.id)
            .is_some_and(|entry| Arc::ptr_eq(entry, &live))
        {
            runs.remove(&job.id);
        }
    }
    drop(live);
    // The writer ends with its last write, and writes nothing once the run
    // has ended in the database.
    drop(report);
    if let Err(error) = writer.await {
        tracing::warn!(analysis = job.id.0, %error, "the report writer stopped");
    }
    // Past its time or taken back, a computation still runs: keep this
    // worker's place until it ends, so no other heavy one starts beside it.
    if !stopping {
        tokio::select! {
            () = computation_over(&mut computed) => {
                // Past its time or cancelled, it still took the processor
                // until now. Queued again, its next run counts its own.
                if unfinished
                    && let Err(error) = db::record_cpu(&inner.pool, &job, meter.millis()).await
                {
                    tracing::warn!(analysis = job.id.0, %error, "could not record the time of an unfinished analysis");
                }
            }
            () = until_stopped(stopped) => {}
        }
    }
}

/// Milliseconds from the start of a run, the report's time.
#[derive(Clone, Copy)]
struct Clock(Instant);

impl Clock {
    fn now(self) -> u64 {
        u64::try_from(self.0.elapsed().as_millis()).unwrap_or(u64::MAX)
    }
}

/// Writes the report each time it changes, until the run drops it. It runs
/// beside the run, so a write that waits for the analysis's row, which the
/// run holds while storing its city, never holds the run up.
fn write_reports(
    queue: &Queue,
    job: &Claimed,
    report: &watch::Sender<Report>,
) -> tokio::task::JoinHandle<()> {
    let mut changes = report.subscribe();
    let pool = queue.inner.pool.clone();
    let job = job.clone();
    tokio::spawn(async move {
        while changes.changed().await.is_ok() {
            let report = changes.borrow_and_update().clone();
            match db::write_report(&pool, &job, &report).await {
                Ok(true) => {}
                // Ended, cancelled or taken back: its report is final.
                Ok(false) => break,
                Err(error) => {
                    tracing::warn!(analysis = job.id.0, %error, "could not write the report")
                }
            }
        }
    })
}

async fn computation_over(computed: &mut watch::Receiver<bool>) {
    // Drops the borrow it returns, which cannot be held across an await.
    let _ = computed.wait_for(|&computing| !computing).await;
}

/// Waits between attempts to write the end of a run. A run whose end is
/// lost is taken back as silent: run again and charged as a city found
/// stored, or failed as interrupted though its city exists.
const FINISH_RETRIES: [Duration; 2] = [Duration::from_millis(200), Duration::from_secs(1)];

async fn finish_with_retries(
    queue: &Queue,
    job: &Claimed,
    end: End<'_>,
    meter: &Meter,
    report: Option<&Report>,
) -> Result<bool, sqlx::Error> {
    let mut waits = FINISH_RETRIES.iter();
    loop {
        match db::finish(&queue.inner.pool, job, end, meter.millis(), report).await {
            Err(error) => match waits.next() {
                Some(&wait) => {
                    tracing::warn!(analysis = job.id.0, %error, "could not end the analysis, trying again");
                    tokio::time::sleep(wait).await;
                }
                None => return Err(error),
            },
            written => {
                if let Ok(true) = written {
                    queue.inner.changed();
                }
                return written;
            }
        }
    }
}

/// Ends a run; false when it was taken back or cancelled before, or its end
/// could not be written.
async fn finish(
    queue: &Queue,
    job: &Claimed,
    end: End<'_>,
    meter: &Meter,
    report: Option<&Report>,
) -> bool {
    let code = match end {
        End::Done(_) => None,
        End::Failed(code, _) => Some(code),
    };
    match finish_with_retries(queue, job, end, meter, report).await {
        Ok(true) => {
            match code {
                None => tracing::info!(analysis = job.id.0, repo = %job.repo, "analysis done"),
                Some(code) => {
                    tracing::info!(analysis = job.id.0, repo = %job.repo, code, "analysis failed")
                }
            }
            true
        }
        Ok(false) => {
            tracing::warn!(analysis = job.id.0, "analysis taken back before it ended");
            false
        }
        Err(error) => {
            tracing::warn!(analysis = job.id.0, %error, "could not end the analysis");
            false
        }
    }
}

/// What one run works with.
struct Run<'a> {
    job: &'a Claimed,
    guards: &'a RunGuards,
    /// Analyses this instance runs at once.
    parallel: usize,
    live: &'a Arc<watch::Sender<Live>>,
    report: &'a Arc<watch::Sender<Report>>,
    clock: Clock,
    computing: &'a Arc<watch::Sender<bool>>,
    meter: &'a Meter,
}

/// Downloads, analyzes and stores one commit.
async fn perform(queue: &Queue, run: Run<'_>) -> Outcome {
    let Run {
        job,
        guards,
        parallel,
        live,
        report,
        clock,
        computing,
        meter,
    } = run;
    let inner = &queue.inner;
    let reported = Arc::clone(live);
    let reading = Arc::clone(report);
    let on_progress: OnProgress = Arc::new(move |progress| {
        if let Progress::Downloaded = progress {
            reading.send_if_modified(|report| report.enter(Phase::Reading, clock.now()));
        }
        reported.send_modify(|live| match progress {
            Progress::WaitingForGithub(wait) => {
                live.github_resumes_at = Some(SystemTime::now() + wait);
            }
            Progress::Downloading { bytes, total } => {
                live.downloaded_bytes = bytes;
                live.total_bytes = total;
                live.github_resumes_at = None;
            }
            Progress::Downloaded => {}
            Progress::Reading { kept, skipped } => {
                live.kept_files = kept;
                live.skipped_files = skipped;
            }
        });
    });
    let ingested = match ingest::ingest(
        &inner.github,
        &job.repo,
        &job.sha,
        &guards.limits,
        on_progress,
        meter,
    )
    .await
    {
        Ok(ingested) => ingested,
        Err(error) => {
            tracing::info!(analysis = job.id.0, %error, "could not download the commit");
            return Outcome::Failed((&error).into());
        }
    };

    report.send_modify(|report| {
        report.read(&ingested);
        report.enter(Phase::Parsing, clock.now());
    });
    enter(queue, job, live, Stage::Analyzing).await;
    let cost = quota::cost(ingested.kept_bytes, ingested.unpacked_bytes);
    // The cost is known: its launcher sees it while the city is computed.
    match db::charge(&inner.pool, job, cost).await {
        Ok(_) => inner.changed(),
        Err(error) => tracing::warn!(analysis = job.id.0, %error, "could not take the cost"),
    }
    let analyze = Arc::clone(&inner.analyze);
    let repo = Repo {
        owner: job.repo.owner().to_owned(),
        name: job.repo.name().to_owned(),
    };
    let sha = job.sha.clone();
    // Weak: a computation that outlives its run tells no one.
    let reported = Arc::downgrade(live);
    let steps = Arc::downgrade(report);
    let on_step = move |step| {
        if let Some(live) = reported.upgrade() {
            live.send_modify(|live| tell(live, step));
        }
        if let Some(phase) = phase(step)
            && let Some(report) = steps.upgrade()
        {
            // Told with each count: written only when the step changes.
            report.send_if_modified(|report| report.enter(phase, clock.now()));
        }
    };
    let measures = Arc::downgrade(report);
    let measure = move |change: &dyn Fn(&mut Report)| {
        if let Some(report) = measures.upgrade() {
            report.send_modify(|report| change(report));
        }
    };
    computing.send_replace(true);
    let held = Computing(Arc::clone(computing));
    let measured = meter.clone();
    // Analyses side by side share the processors rather than each taking them all.
    let threads = cpu::threads_per_analysis(parallel);
    let mut computation = tokio::task::spawn_blocking(move || {
        let _held = held;
        measured.measure_pool(threads, move || {
            let result = analyze(repo, sha, ingested.files, ingested.ignored, &on_step);
            measure(&|report| report.mapped(&result));
            let encoded = results::encode(&result)?;
            measure(&|report| report.encoded(encoded.raw_size(), encoded.stored_size()));
            // Without its preview, the city is still served: the preview is
            // drawn again when asked for.
            let preview = preview::png(&result)
                .inspect_err(|error| tracing::warn!(%error, "could not draw the social preview"))
                .ok();
            Ok::<_, results::StoreError>(encoded.with_preview(preview))
        })
    });
    let encoded = match tokio::time::timeout(guards.analysis_timeout, &mut computation).await {
        Err(_) => return Outcome::TimedOut,
        Ok(Err(error)) => {
            tracing::error!(analysis = job.id.0, %error, "the analysis panicked");
            return Outcome::Failed(Failure::Internal);
        }
        Ok(Ok(Err(error))) => {
            tracing::error!(analysis = job.id.0, %error, "the analysis gave a result that cannot be stored");
            return Outcome::Failed((&error).into());
        }
        Ok(Ok(Ok(encoded))) => encoded,
    };

    report.send_if_modified(|report| report.enter(Phase::Building, clock.now()));
    enter(queue, job, live, Stage::Storing).await;
    let last = report.borrow().clone();
    match store(queue, job, &encoded, cost, meter, last, clock).await {
        Ok(true) => Outcome::Done,
        Ok(false) => {
            tracing::info!(
                analysis = job.id.0,
                "analysis cancelled or taken back before its city was stored, dropped"
            );
            Outcome::TakenBack
        }
        Err(error) => {
            tracing::error!(analysis = job.id.0, %error, "could not store the result");
            Outcome::Failed((&error).into())
        }
    }
}

/// Stores the city and ends the run in one transaction: an analysis
/// cancelled or taken back meanwhile stores nothing (false). The city goes
/// first, so the repository's row is locked before the analysis's, as a
/// launch locks them. The last step of the report ends once it is stored.
async fn store(
    queue: &Queue,
    job: &Claimed,
    encoded: &results::Encoded,
    cost: i32,
    meter: &Meter,
    mut report: Report,
    clock: Clock,
) -> Result<bool, results::StoreError> {
    let dates = Dates {
        committed_at: Some(&job.committed_at),
        requested_at: Some(&job.requested_at),
    };
    let mut tx = queue.inner.pool.begin().await?;
    results::save_in(&mut tx, encoded, dates).await?;
    report.close(clock.now());
    if !db::finish(
        &mut *tx,
        job,
        End::Done(Some(cost)),
        meter.millis(),
        Some(&report),
    )
    .await?
    {
        // Dropped without a commit: the city is not stored.
        return Ok(false);
    }
    tx.commit().await?;
    Ok(true)
}

/// The step of the report an analyzer's step starts, if it starts one.
fn phase(step: analyzer::Step) -> Option<Phase> {
    match step {
        // Entered with the analysis.
        analyzer::Step::Parsing { .. } => None,
        analyzer::Step::Resolving { .. } => Some(Phase::Resolving),
        analyzer::Step::Mapping => Some(Phase::Mapping),
        // What follows is encoding and storing the city.
        analyzer::Step::Mapped { .. } => Some(Phase::Building),
    }
}

/// Records a step of the analysis in its live progress.
fn tell(live: &mut Live, step: analyzer::Step) {
    // Counts told from several threads may cross: keep the highest.
    match step {
        analyzer::Step::Parsing { parsed, total } => {
            live.step = Some(Step::Parsing);
            live.parsed_files = live.parsed_files.max(parsed);
            live.files_to_parse = Some(total);
        }
        analyzer::Step::Resolving { resolved, total } => {
            live.step = Some(Step::Resolving);
            live.resolved_imports = live.resolved_imports.max(resolved);
            live.imports_to_resolve = Some(total);
        }
        analyzer::Step::Mapping => live.step = Some(Step::Mapping),
        analyzer::Step::Mapped { islands } => live.islands = Some(islands),
    }
}

async fn enter(queue: &Queue, job: &Claimed, live: &watch::Sender<Live>, stage: Stage) {
    let step = match stage {
        Stage::Downloading => Step::Downloading,
        Stage::Analyzing => Step::Parsing,
        Stage::Storing => Step::Storing,
    };
    live.send_modify(|live| {
        live.stage = Some(stage);
        live.step = Some(step);
        live.github_resumes_at = None;
    });
    match db::set_stage(&queue.inner.pool, job, stage).await {
        Ok(_) => queue.inner.changed(),
        Err(error) => tracing::warn!(analysis = job.id.0, %error, "could not record the stage"),
    }
}

/// Takes back, every few seconds, the analyses whose runner went silent.
pub async fn reap(queue: Queue, mut stopped: watch::Receiver<bool>) {
    let inner = &queue.inner;
    let mut tick = tokio::time::interval(inner.config.heartbeat_every);
    tick.set_missed_tick_behavior(MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            _ = tick.tick() => {}
            () = until_stopped(&mut stopped) => return,
        }
        match db::reap(
            &inner.pool,
            inner.config.stale_after,
            inner.config.max_attempts,
        )
        .await
        {
            Ok((0, 0)) => {}
            Ok((queued, failed)) => {
                tracing::warn!(queued, failed, "silent analyses taken back");
                inner.changed();
                if queued > 0 {
                    inner.wake.notify_one();
                }
            }
            Err(error) => tracing::warn!(%error, "could not look for silent analyses"),
        }
    }
}
