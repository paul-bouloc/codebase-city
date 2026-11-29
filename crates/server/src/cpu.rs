//! The processor time an analysis takes, summed over every thread that
//! works for it, so that analyses running side by side never count each
//! other's work.

use std::panic::{self, AssertUnwindSafe};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use cpu_time::ThreadTime;

/// The threads of one analysis: the machine's processors shared by the
/// analyses that may run at once, at least one.
pub fn threads_per_analysis(parallel: usize) -> usize {
    let processors = std::thread::available_parallelism().map_or(1, usize::from);
    (processors / parallel.max(1)).max(1)
}

/// Processor time added up from the threads of one analysis. Cloned, it
/// counts into the same total.
#[derive(Debug, Clone, Default)]
pub struct Meter(Arc<AtomicU64>);

impl Meter {
    /// The time counted so far, in milliseconds.
    pub fn millis(&self) -> u64 {
        self.0.load(Ordering::Relaxed) / 1_000_000
    }

    fn add(&self, time: Duration) {
        let nanos = u64::try_from(time.as_nanos()).unwrap_or(u64::MAX);
        self.0.fetch_add(nanos, Ordering::Relaxed);
    }

    /// Runs `work` on the calling thread, and counts the processor time it
    /// takes there, even when it panics. A thread whose clock cannot be
    /// read counts nothing.
    pub fn measure<R>(&self, work: impl FnOnce() -> R) -> R {
        let start = ThreadTime::try_now().ok();
        let result = panic::catch_unwind(AssertUnwindSafe(work));
        if let Some(time) = start.and_then(|start| start.try_elapsed().ok()) {
            self.add(time);
        }
        result.unwrap_or_else(|payload| panic::resume_unwind(payload))
    }

    /// Runs `work` in a pool of `threads` threads of its own, where rayon's
    /// parallel iterators run too, and counts the processor time of every
    /// thread of the pool, even when `work` panics. Blocks until `work` ends.
    pub fn measure_pool<R: Send>(&self, threads: usize, work: impl FnOnce() -> R + Send) -> R {
        let pool = match rayon::ThreadPoolBuilder::new()
            .num_threads(threads.max(1))
            .thread_name(|index| format!("analysis-{index}"))
            .build()
        {
            Ok(pool) => pool,
            Err(error) => {
                tracing::warn!(%error, "could not start the threads of an analysis, its time is not counted");
                return work();
            }
        };
        let result = panic::catch_unwind(AssertUnwindSafe(|| pool.install(work)));
        // The threads of the pool worked for this analysis only: their
        // clocks hold its time.
        let times = pool.broadcast(|_| ThreadTime::try_now().ok().map(|time| time.as_duration()));
        for time in times.into_iter().flatten() {
            self.add(time);
        }
        result.unwrap_or_else(|payload| panic::resume_unwind(payload))
    }
}

#[cfg(test)]
mod tests {
    use rayon::prelude::*;

    use super::*;

    /// Keeps a processor busy for `time` of this thread's processor time,
    /// however busy the machine is.
    fn spin(time: Duration) -> u64 {
        let start = ThreadTime::now();
        let mut turns = 0u64;
        while start.elapsed() < time {
            turns = std::hint::black_box(turns.wrapping_add(1));
        }
        turns
    }

    #[test]
    fn the_calling_thread_is_counted() {
        let meter = Meter::default();
        meter.measure(|| spin(Duration::from_millis(60)));
        assert!((40..400).contains(&meter.millis()), "{} ms", meter.millis());
    }

    #[test]
    fn every_thread_of_the_pool_is_counted() {
        let meter = Meter::default();
        meter.measure_pool(4, || {
            (0..4).into_par_iter().for_each(|_| {
                spin(Duration::from_millis(60));
            });
        });
        // Four parts of 60 ms each, however many threads ran them.
        assert!(meter.millis() >= 160, "{} ms", meter.millis());
    }

    #[test]
    fn a_meter_left_alone_counts_nothing_of_other_work() {
        let meter = Meter::default();
        let other = Meter::default();
        std::thread::scope(|scope| {
            scope.spawn(|| other.measure_pool(2, || spin(Duration::from_millis(80))));
            meter.measure_pool(2, || ());
        });
        assert!(meter.millis() < 40, "{} ms", meter.millis());
        assert!(other.millis() >= 60, "{} ms", other.millis());
    }

    #[test]
    fn analyses_share_the_processors() {
        let processors = std::thread::available_parallelism().map_or(1, usize::from);
        assert_eq!(threads_per_analysis(1), processors);
        assert_eq!(threads_per_analysis(0), processors);
        assert_eq!(threads_per_analysis(processors * 2), 1);
    }

    #[test]
    fn the_pool_has_the_threads_asked_for() {
        let meter = Meter::default();
        assert_eq!(meter.measure_pool(3, rayon::current_num_threads), 3);
        assert_eq!(meter.measure_pool(0, rayon::current_num_threads), 1);
    }

    #[test]
    fn a_panic_still_counts_its_time() {
        let meter = Meter::default();
        let caught = panic::catch_unwind(AssertUnwindSafe(|| {
            meter.measure_pool(4, || {
                spin(Duration::from_millis(60));
                panic!("the analysis broke");
            })
        }));
        assert!(caught.is_err());
        assert!(meter.millis() >= 40, "{} ms", meter.millis());
    }
}
