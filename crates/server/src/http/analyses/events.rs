//! Following an analysis live, as server-sent events.
//!
//! Each `progress` event is a whole picture of the analysis: what `GET
//! /api/analyses/{id}` answers, plus its live counts when this instance
//! runs it. A client that reconnects has nothing to catch up on. Once the
//! analysis is over, a last picture, then an `end` event, and the stream
//! closes.

use std::convert::Infallible;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::extract::rejection::PathRejection;
use axum::extract::{Extension, Path, State};
use axum::http::header::CACHE_CONTROL;
use axum::http::{HeaderName, HeaderValue, StatusCode};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use futures_util::stream;
use serde::Serialize;
use tokio::sync::{OwnedSemaphorePermit, watch};
use tokio::time::Instant;

use super::{Followed, error, failed, followed, no_such_analysis, picture, viewer};
use crate::http::AppState;
use crate::http::auth::SignedIn;
use crate::http::limits::{self, StreamSlot};
use crate::queue::{AnalysisId, Live, SharedReading, Step};
use crate::rate_limit::ClientKey;

/// Least time between two pictures, unless the state, stage or step changes.
const EVERY: Duration = Duration::from_millis(250);
/// How often the database is read again, for what another instance does.
const POLL_EVERY: Duration = Duration::from_secs(2);
/// A comment that keeps the connection open through proxies.
const KEEP_ALIVE: Duration = Duration::from_secs(15);

const NO_BUFFERING: HeaderName = HeaderName::from_static("x-accel-buffering");

pub(super) async fn follow_live(
    State(state): State<AppState>,
    Extension(client): Extension<ClientKey>,
    signed_in: Option<SignedIn>,
    id: Result<Path<i64>, PathRejection>,
) -> Response {
    let Ok(Path(id)) = id else {
        return no_such_analysis();
    };
    let id = AnalysisId(id);
    let viewer = viewer(signed_in);
    let Some(slot) = state.limits.open_stream(client) else {
        return limits::too_many_streams();
    };
    let Some(permit) = state.queue.follower() else {
        tracing::warn!("too many progress streams open");
        return error(
            StatusCode::SERVICE_UNAVAILABLE,
            "unavailable",
            "Codebase City is busy. Try again in a moment.",
        );
    };
    // Subscribed before the first read, so no change slips in between.
    let changes = state.queue.changes();
    let closing = state.queue.closing();
    let picture = match followed(&state, id, viewer).await {
        Ok(Some(picture)) => picture,
        Ok(None) => return no_such_analysis(),
        Err(error) => return failed(&error),
    };
    let follower = Follower {
        reading: state.queue.shared_reading(id),
        state,
        id,
        viewer,
        changes,
        closing,
        live: None,
        picture,
        wanted: None,
        read_at: Instant::now(),
        sent: None,
        ended: false,
        _permit: permit,
        _slot: slot,
    };
    let events = stream::unfold(follower, |mut follower| async move {
        let event = follower.next().await?;
        Some((Ok::<_, Infallible>(event), follower))
    });
    (
        [
            (CACHE_CONTROL, HeaderValue::from_static("no-store")),
            (NO_BUFFERING, HeaderValue::from_static("no")),
        ],
        Sse::new(events).keep_alive(KeepAlive::new().interval(KEEP_ALIVE)),
    )
        .into_response()
}

/// The live counts of an analysis this instance runs.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct LiveCounts {
    step: Option<&'static str>,
    downloaded_bytes: u64,
    total_bytes: Option<u64>,
    kept_files: u32,
    skipped_files: u32,
    parsed_files: u32,
    files_to_parse: Option<u32>,
    resolved_imports: u32,
    imports_to_resolve: Option<u32>,
    islands: Option<u32>,
    github_resumes_at: Option<String>,
}

impl From<Live> for LiveCounts {
    fn from(live: Live) -> Self {
        Self {
            step: live.step.map(Step::code),
            downloaded_bytes: live.downloaded_bytes,
            total_bytes: live.total_bytes,
            kept_files: live.kept_files,
            skipped_files: live.skipped_files,
            parsed_files: live.parsed_files,
            files_to_parse: live.files_to_parse,
            resolved_imports: live.resolved_imports,
            imports_to_resolve: live.imports_to_resolve,
            islands: live.islands,
            github_resumes_at: live.github_resumes_at.map(rfc3339),
        }
    }
}

#[derive(Serialize)]
struct Picture<'a> {
    #[serde(flatten)]
    followed: &'a Followed,
    /// None unless this instance runs the analysis.
    live: Option<LiveCounts>,
}

/// What a picture was last sent with: a change of any sends it at once.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Phase {
    state: &'static str,
    stage: Option<&'static str>,
    step: Option<Step>,
}

struct Sent {
    json: String,
    phase: Phase,
    at: Instant,
}

/// One client following one analysis.
struct Follower {
    reading: SharedReading,
    state: AppState,
    id: AnalysisId,
    viewer: Option<i64>,
    changes: watch::Receiver<Instant>,
    closing: watch::Receiver<bool>,
    /// While this instance runs the analysis.
    live: Option<watch::Receiver<Live>>,
    /// The analysis as the database last gave it.
    picture: Followed,
    /// A reading of the database taken after this instant, to get first.
    wanted: Option<Instant>,
    /// When the database was last read.
    read_at: Instant,
    sent: Option<Sent>,
    ended: bool,
    _permit: OwnedSemaphorePermit,
    /// Counted against the viewer's address until the stream closes.
    _slot: StreamSlot,
}

impl Follower {
    /// The next event to send; none to close the stream.
    async fn next(&mut self) -> Option<Event> {
        if self.ended {
            return None;
        }
        loop {
            // Counts may move without a pause, and the picture with them:
            // the database is read again all the same.
            if self.changes.has_changed().unwrap_or(false) {
                self.changed();
            }
            if self.read_at.elapsed() >= POLL_EVERY {
                self.want(polled());
            }
            if let Some(not_before) = self.wanted.take() {
                self.read_at = Instant::now();
                match self.reading.read(not_before).await {
                    Ok(Some(reading)) => {
                        self.picture = picture(&reading, self.viewer, self.state.queue.limits())
                    }
                    // Removed with its repository.
                    Ok(None) => return None,
                    // The next change or poll tries again.
                    Err(error) => {
                        tracing::warn!(analysis = self.id.0, %error, "could not read a followed analysis")
                    }
                }
            }
            let building = self.picture.state == "building";
            if !building {
                self.live = None;
            } else if self.live.is_none() {
                self.live = self.state.queue.watch(self.id);
            }
            let live = self.live.as_mut().map(|live| *live.borrow_and_update());
            let mut followed = self.picture.clone();
            // The run moves to its next stage a moment before the database.
            if let Some(stage) = live.and_then(|live| live.stage) {
                followed.stage = Some(stage.code());
            }
            let phase = Phase {
                state: followed.state,
                stage: followed.stage,
                step: live.and_then(|live| live.step),
            };
            let json = match serde_json::to_string(&Picture {
                followed: &followed,
                live: live.map(LiveCounts::from),
            }) {
                Ok(json) => json,
                Err(error) => {
                    tracing::error!(%error, "could not write a progress event");
                    return None;
                }
            };
            match &self.sent {
                Some(sent) if sent.json == json => {}
                Some(sent) if sent.phase == phase && sent.at.elapsed() < EVERY => {
                    let due = sent.at + EVERY;
                    // A change of the analysis goes out at once.
                    tokio::select! {
                        () = tokio::time::sleep_until(due) => continue,
                        _ = self.changes.changed() => {
                            self.changed();
                            continue;
                        }
                        () = closed(&mut self.closing) => return None,
                    }
                }
                _ => {
                    let event = Event::default().event("progress").data(&json);
                    self.sent = Some(Sent {
                        json,
                        phase,
                        at: Instant::now(),
                    });
                    return Some(event);
                }
            }
            if is_over(self.picture.state) {
                self.ended = true;
                return Some(Event::default().event("end").data("{}"));
            }
            self.wait().await?;
        }
    }

    /// Waits for something that may change the picture; none once the
    /// server closes.
    async fn wait(&mut self) -> Option<()> {
        let watched = &mut self.live;
        let live = async {
            match watched {
                Some(live) => live.changed().await.is_ok(),
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            changed = live => {
                // Its run ended here: the database says how.
                if !changed {
                    self.live = None;
                    self.want(Instant::now());
                }
            }
            _ = self.changes.changed() => self.changed(),
            () = tokio::time::sleep_until(self.read_at + POLL_EVERY) => self.want(polled()),
            () = closed(&mut self.closing) => return None,
        }
        Some(())
    }
}

impl Follower {
    /// Asks for a reading taken after `not_before`.
    fn want(&mut self, not_before: Instant) {
        self.wanted = Some(
            self.wanted
                .map_or(not_before, |wanted| wanted.max(not_before)),
        );
    }

    /// The queue changed: a reading taken after the change will do, so the
    /// followers woken by it share one.
    fn changed(&mut self) {
        let at = *self.changes.borrow_and_update();
        self.want(at);
    }
}

/// What a poll asks for: a reading of the last second, so followers that
/// poll at different moments share readings too.
fn polled() -> Instant {
    let now = Instant::now();
    now.checked_sub(POLL_EVERY / 2).unwrap_or(now)
}

fn is_over(state: &str) -> bool {
    matches!(state, "done" | "failed" | "cancelled")
}

async fn closed(closing: &mut watch::Receiver<bool>) {
    // The queue holds the sender as long as a stream holds the queue: only
    // a true value ends this wait.
    let _ = closing.wait_for(|&closing| closing).await;
}

/// `time` as RFC 3339, in UTC, to the second.
fn rfc3339(time: SystemTime) -> String {
    let seconds = time
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_secs());
    let (days, of_day) = (seconds / 86_400, seconds % 86_400);
    // Days to a civil date: Howard Hinnant's `civil_from_days`.
    let days = days + 719_468;
    let era = days / 146_097;
    let of_era = days % 146_097;
    let year_of_era = (of_era - of_era / 1_460 + of_era / 36_524 - of_era / 146_096) / 365;
    let of_year = of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted_month = (5 * of_year + 2) / 153;
    let day = of_year - (153 * shifted_month + 2) / 5 + 1;
    let month = if shifted_month < 10 {
        shifted_month + 3
    } else {
        shifted_month - 9
    };
    let year = year_of_era + era * 400 + u64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        of_day / 3_600,
        of_day / 60 % 60,
        of_day % 60
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rfc3339_writes_utc_dates() {
        let at = |seconds| rfc3339(UNIX_EPOCH + Duration::from_secs(seconds));
        assert_eq!(at(0), "1970-01-01T00:00:00Z");
        assert_eq!(at(951_782_400), "2000-02-29T00:00:00Z");
        assert_eq!(at(1_795_000_000), "2026-11-18T11:06:40Z");
        assert_eq!(at(4_107_542_399), "2100-02-28T23:59:59Z");
    }
}
