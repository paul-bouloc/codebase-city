//! Readings of an analysis shared by everyone who follows it: a change of
//! the queue wakes every follower at once, and one of them reads the
//! database for all.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError, Weak};

use tokio::time::Instant;

use super::{AnalysisId, Queue, Reading};

/// The last reading of an analysis, and when it was taken.
struct Last {
    /// Taken after this instant: the database was read after it.
    at: Instant,
    reading: Option<Arc<Reading>>,
}

type Slot = tokio::sync::Mutex<Option<Last>>;

/// One slot per analysis followed, gone with its last follower.
#[derive(Default)]
pub(super) struct Readings(Mutex<HashMap<AnalysisId, Weak<Slot>>>);

impl Readings {
    fn slot(&self, id: AnalysisId) -> Arc<Slot> {
        let mut slots = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(slot) = slots.get(&id).and_then(Weak::upgrade) {
            return slot;
        }
        slots.retain(|_, slot| slot.strong_count() > 0);
        let slot = Arc::new(Slot::default());
        slots.insert(id, Arc::downgrade(&slot));
        slot
    }
}

/// What one follower reads an analysis through.
pub struct SharedReading {
    queue: Queue,
    id: AnalysisId,
    slot: Arc<Slot>,
}

impl SharedReading {
    pub(super) fn new(queue: &Queue, id: AnalysisId) -> Self {
        Self {
            queue: queue.clone(),
            id,
            slot: queue.inner.readings.slot(id),
        }
    }

    /// The analysis as read from the database after `not_before`, by this
    /// follower or another one; none if it does not exist.
    pub async fn read(&self, not_before: Instant) -> Result<Option<Arc<Reading>>, sqlx::Error> {
        // Followers woken together wait here for the first one's reading.
        let mut last = self.slot.lock().await;
        if let Some(last) = last.as_ref().filter(|last| last.at >= not_before) {
            return Ok(last.reading.clone());
        }
        let at = Instant::now();
        let reading = self.queue.read(self.id).await?.map(Arc::new);
        *last = Some(Last {
            at,
            reading: reading.clone(),
        });
        Ok(reading)
    }
}
