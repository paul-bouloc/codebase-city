//! Rate limits on the API, by client address (see [`crate::rate_limit`]).
//!
//! Two buckets per address: `github` for the routes that spend the
//! server's GitHub token (a description, signing in, a launch), `api` for
//! every route, those included. Plus a bound on the progress streams an
//! address keeps open. `/api/health` is never limited.

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use axum::extract::connect_info::MockConnectInfo;
use axum::extract::{ConnectInfo, Request, State};
use axum::http::header::RETRY_AFTER;
use axum::http::{HeaderValue, Method, StatusCode};
use axum::middleware::Next;
use axum::response::Response;
use tokio::time::Instant;

use super::{AppState, error};
use crate::rate_limit::{self, ClientIp, ClientKey, Rate, Table};

/// 10 a minute, 10 at once: a visit spends one or two.
const GITHUB: Rate = Rate {
    every: Duration::from_secs(6),
    burst: 10,
};
/// 120 a minute, 60 at once: a visit spends a handful.
const API: Rate = Rate {
    every: Duration::from_millis(500),
    burst: 60,
};
/// Progress streams an address keeps open at once.
const STREAMS_PER_CLIENT: u32 = 8;
/// What a refused stream is told to wait; the page reconnects by itself.
const STREAM_RETRY_AFTER: Duration = Duration::from_secs(15);
/// Addresses counted at most per bucket.
const MAX_CLIENTS: usize = 100_000;
/// Least time between two log lines about the same thing.
const LOG_EVERY: Duration = Duration::from_secs(60);

/// The rate limits of one instance, shared by its requests.
#[derive(Debug, Clone)]
pub struct Limits {
    inner: Arc<Inner>,
}

#[derive(Debug)]
struct Inner {
    source: ClientIp,
    github: Mutex<Table<ClientKey>>,
    api: Mutex<Table<ClientKey>>,
    streams: Mutex<HashMap<ClientKey, u32>>,
    logs: Mutex<Logs>,
}

impl Limits {
    pub fn new(source: ClientIp) -> Self {
        Self {
            inner: Arc::new(Inner {
                source,
                github: Mutex::new(Table::new(GITHUB, MAX_CLIENTS)),
                api: Mutex::new(Table::new(API, MAX_CLIENTS)),
                streams: Mutex::new(HashMap::new()),
                logs: Mutex::new(Logs::default()),
            }),
        }
    }

    /// A place for one more progress stream of this address, given back
    /// when dropped; `None` when it already keeps enough open.
    pub fn open_stream(&self, client: ClientKey) -> Option<StreamSlot> {
        let mut streams = lock(&self.inner.streams);
        let open = streams.entry(client).or_insert(0);
        if *open >= STREAMS_PER_CLIENT {
            drop(streams);
            self.refused(Bucket::Streams, "progress stream");
            return None;
        }
        *open += 1;
        Some(StreamSlot {
            inner: Arc::clone(&self.inner),
            client,
        })
    }

    fn refused(&self, bucket: Bucket, route: &'static str) {
        let pending = lock(&self.inner.logs).refusals(bucket).note(Instant::now());
        if let Some(refused) = pending {
            tracing::info!(bucket = bucket.name(), route, refused, "rate limit reached");
        }
    }
}

/// One open progress stream, counted against its address while it lives.
#[derive(Debug)]
pub struct StreamSlot {
    inner: Arc<Inner>,
    client: ClientKey,
}

impl Drop for StreamSlot {
    fn drop(&mut self) {
        let mut streams = lock(&self.inner.streams);
        if let Some(open) = streams.get_mut(&self.client) {
            *open = open.saturating_sub(1);
            if *open == 0 {
                streams.remove(&self.client);
            }
        }
    }
}

/// The refusal of a stream, for its handler.
pub fn too_many_streams() -> Response {
    too_many(STREAM_RETRY_AFTER)
}

/// Counts each API request against its address; 429 `rate_limited` past a
/// limit. Leaves the address's [`ClientKey`] in the request, for the
/// progress stream.
pub async fn limit(State(state): State<AppState>, mut request: Request, next: Next) -> Response {
    let Some(route) = classify(request.method(), request.uri().path()) else {
        return next.run(request).await;
    };
    let Some(peer) = peer(&request) else {
        tracing::error!("no connection info: serve the app with its connect info");
        return error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "internal",
            "Something went wrong on our side.",
        );
    };
    let limits = &state.limits;
    let (address, header_missing) =
        rate_limit::client_address(&limits.inner.source, request.headers(), peer);
    if header_missing
        && lock(&limits.inner.logs)
            .header_missing
            .note(Instant::now())
            .is_some()
    {
        tracing::warn!(
            "the client address header is missing or unreadable: \
             counting by the connection's address"
        );
    }
    let client = ClientKey::from(address);

    let now = Instant::now();
    let taken = lock(&limits.inner.api)
        .take(client, now)
        .map_err(|wait| (Bucket::Api, wait));
    let taken = taken.and_then(|()| match route {
        Route::Github(_) => lock(&limits.inner.github)
            .take(client, now)
            .map_err(|wait| (Bucket::Github, wait)),
        Route::Api => Ok(()),
    });
    if let Err((bucket, wait)) = taken {
        limits.refused(bucket, route.name());
        return too_many(wait);
    }

    request.extensions_mut().insert(client);
    next.run(request).await
}

/// The connection's address, or the one tests give.
fn peer(request: &Request) -> Option<IpAddr> {
    let extensions = request.extensions();
    extensions
        .get::<ConnectInfo<SocketAddr>>()
        .map(|ConnectInfo(addr)| addr.ip())
        .or_else(|| {
            extensions
                .get::<MockConnectInfo<SocketAddr>>()
                .map(|MockConnectInfo(addr)| addr.ip())
        })
}

/// Which bucket a request counts against, `None` for one never limited.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Route {
    /// Spends the server's GitHub token; named for the logs.
    Github(&'static str),
    Api,
}

impl Route {
    fn name(self) -> &'static str {
        match self {
            Self::Github(name) => name,
            Self::Api => "api",
        }
    }
}

fn classify(method: &Method, path: &str) -> Option<Route> {
    // Nested under `/api`, the path comes without it; tolerate both.
    let path = path.strip_prefix("/api").unwrap_or(path);
    if path == "/health" {
        None
    } else if path.starts_with("/repos/") {
        Some(Route::Github("repository description"))
    } else if path == "/auth/github" || path.starts_with("/auth/github/") {
        Some(Route::Github("sign-in"))
    } else if *method == Method::POST && path == "/analyses" {
        Some(Route::Github("launch"))
    } else {
        Some(Route::Api)
    }
}

fn too_many(wait: Duration) -> Response {
    let mut response = error(
        StatusCode::TOO_MANY_REQUESTS,
        "rate_limited",
        "Too many requests. Try again in a moment.",
    );
    response.headers_mut().insert(
        RETRY_AFTER,
        HeaderValue::from(rate_limit::retry_after_seconds(wait)),
    );
    response
}

#[derive(Debug, Clone, Copy)]
enum Bucket {
    Github,
    Api,
    Streams,
}

impl Bucket {
    fn name(self) -> &'static str {
        match self {
            Self::Github => "github",
            Self::Api => "api",
            Self::Streams => "streams",
        }
    }
}

/// What gets logged, at most a line a minute each, so that an attack
/// cannot fill the logs.
#[derive(Debug, Default)]
struct Logs {
    github: Throttled,
    api: Throttled,
    streams: Throttled,
    header_missing: Throttled,
}

impl Logs {
    fn refusals(&mut self, bucket: Bucket) -> &mut Throttled {
        match bucket {
            Bucket::Github => &mut self.github,
            Bucket::Api => &mut self.api,
            Bucket::Streams => &mut self.streams,
        }
    }
}

/// Counts events, and says when to log them with how many there were.
#[derive(Debug, Default)]
struct Throttled {
    logged_at: Option<Instant>,
    pending: u64,
}

impl Throttled {
    fn note(&mut self, now: Instant) -> Option<u64> {
        self.pending += 1;
        let due = self
            .logged_at
            .is_none_or(|logged_at| now.duration_since(logged_at) >= LOG_EVERY);
        if !due {
            return None;
        }
        self.logged_at = Some(now);
        Some(std::mem::take(&mut self.pending))
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    // A panic while holding the lock leaves the counts still usable.
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[cfg(test)]
mod tests {
    use std::net::Ipv4Addr;

    use super::*;

    #[test]
    fn routes_are_sorted_into_buckets() {
        let get = |path| classify(&Method::GET, path);
        assert_eq!(get("/api/health"), None);
        assert_eq!(get("/health"), None);
        assert_eq!(
            get("/repos/acme/harbor"),
            Some(Route::Github("repository description"))
        );
        assert_eq!(get("/auth/github"), Some(Route::Github("sign-in")));
        assert_eq!(get("/auth/github/callback"), Some(Route::Github("sign-in")));
        assert_eq!(
            classify(&Method::POST, "/analyses"),
            Some(Route::Github("launch"))
        );
        assert_eq!(get("/analyses/4"), Some(Route::Api));
        assert_eq!(
            classify(&Method::POST, "/analyses/4/cancel"),
            Some(Route::Api)
        );
        assert_eq!(get("/cities/acme/harbor"), Some(Route::Api));
        assert_eq!(get("/me"), Some(Route::Api));
        assert_eq!(get("/auth/githubx"), Some(Route::Api));
    }

    #[test]
    fn an_address_keeps_eight_streams_open_at_most() {
        let limits = Limits::new(ClientIp::Connection);
        let client = ClientKey::from(IpAddr::V4(Ipv4Addr::new(203, 0, 113, 7)));
        let other = ClientKey::from(IpAddr::V4(Ipv4Addr::new(203, 0, 113, 8)));
        let mut slots: Vec<StreamSlot> = (0..8)
            .map(|_| limits.open_stream(client).unwrap())
            .collect();
        assert!(limits.open_stream(client).is_none());
        assert!(limits.open_stream(other).is_some());

        slots.pop();
        let last = limits.open_stream(client).unwrap();
        drop(slots);
        drop(last);
        assert!(lock(&limits.inner.streams).is_empty());
    }

    #[test]
    fn a_log_line_a_minute_at_most_with_the_count() {
        let mut throttled = Throttled::default();
        let start = Instant::now();
        assert_eq!(throttled.note(start), Some(1));
        assert_eq!(throttled.note(start + Duration::from_secs(1)), None);
        assert_eq!(throttled.note(start + Duration::from_secs(59)), None);
        assert_eq!(throttled.note(start + Duration::from_secs(60)), Some(3));
        assert_eq!(throttled.note(start + Duration::from_secs(61)), None);
    }
}
