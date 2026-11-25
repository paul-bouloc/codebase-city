//! What an analysis says about itself as it computes, for a progress screen.

use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::time::{Duration, Instant};

/// Where an analysis stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Step {
    /// Files parsed so far, out of the files in an analyzed language.
    Parsing { parsed: u32, total: u32 },
    /// Imports resolved so far, out of every import the files make.
    Resolving { resolved: u32, total: u32 },
    /// Building the graph, the roles, the islands and the layers.
    Mapping,
    /// The architecture is mapped, in this many islands.
    Mapped { islands: u32 },
}

/// Told each [`Step`], from any thread of the computation.
pub type OnStep<'a> = dyn Fn(Step) + Sync + 'a;

/// Least time between two counts told while a step runs.
const EVERY: Duration = Duration::from_millis(100);

/// Counts work done by many threads, and tells the count at most every
/// [`EVERY`]. The count told last, by [`Counter::finish`], is exact.
pub(crate) struct Counter<'a> {
    done: AtomicU32,
    total: u32,
    started: Instant,
    /// When the next count may be told, in nanoseconds from `started`.
    next: AtomicU64,
    tell: &'a (dyn Fn(u32, u32) + Sync),
}

impl<'a> Counter<'a> {
    /// Tells a count of 0 at once.
    pub(crate) fn start(total: u32, tell: &'a (dyn Fn(u32, u32) + Sync)) -> Self {
        tell(0, total);
        Self {
            done: AtomicU32::new(0),
            total,
            started: Instant::now(),
            next: AtomicU64::new(nanos(EVERY)),
            tell,
        }
    }

    pub(crate) fn add(&self, count: u32) {
        if count == 0 {
            return;
        }
        let done = self
            .done
            .fetch_add(count, Ordering::Relaxed)
            .saturating_add(count);
        let now = nanos(self.started.elapsed());
        let next = self.next.load(Ordering::Relaxed);
        // One thread wins each window; the others go on without waiting.
        if now >= next
            && self
                .next
                .compare_exchange(
                    next,
                    now.saturating_add(nanos(EVERY)),
                    Ordering::Relaxed,
                    Ordering::Relaxed,
                )
                .is_ok()
        {
            (self.tell)(done.min(self.total), self.total);
        }
    }

    /// Tells the final count, once every thread is done.
    pub(crate) fn finish(self) {
        (self.tell)(self.done.into_inner().min(self.total), self.total);
    }
}

fn nanos(duration: Duration) -> u64 {
    u64::try_from(duration.as_nanos()).unwrap_or(u64::MAX)
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use rayon::prelude::*;

    use super::*;

    #[test]
    fn a_counter_tells_zero_then_an_exact_final_count() {
        let told = Mutex::new(Vec::new());
        let tell = |done, total| told.lock().unwrap().push((done, total));
        let counter = Counter::start(1_000, &tell);
        (0..1_000).into_par_iter().for_each(|_| counter.add(1));
        counter.finish();
        let told = told.into_inner().unwrap();
        assert_eq!(told.first(), Some(&(0, 1_000)));
        assert_eq!(told.last(), Some(&(1_000, 1_000)));
    }

    #[test]
    fn a_counter_tells_at_most_every_window() {
        let told = Mutex::new(0);
        let tell = |_, _| *told.lock().unwrap() += 1;
        let counter = Counter::start(u32::MAX, &tell);
        let started = Instant::now();
        while started.elapsed() < Duration::from_millis(250) {
            counter.add(1);
        }
        counter.finish();
        // 0, at most one per 100 ms window, and the final count.
        assert!(*told.lock().unwrap() <= 4, "{}", told.lock().unwrap());
    }
}
