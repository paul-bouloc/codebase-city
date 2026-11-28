//! Rate limits by client address, kept in memory only: an address is
//! never logged nor stored, not even hashed, and is forgotten at most
//! [`PURGE_EVERY`] after its window has passed.
//!
//! Each limit is a GCRA: per key, the time at which its bucket would be
//! full again. No counter, no background task.

use std::collections::HashMap;
use std::fmt;
use std::hash::Hash;
use std::net::IpAddr;
use std::time::Duration;

use axum::http::{HeaderMap, HeaderName};
use tokio::time::Instant;

/// A sustained rate, and how many requests may come at once.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rate {
    /// One request per `every`, sustained.
    pub every: Duration,
    /// Requests accepted in a row from a full bucket. At least 1.
    pub burst: u32,
}

impl Rate {
    /// How far ahead of now a key's full-again time may be and still let a
    /// request through.
    fn tolerance(self) -> Duration {
        self.every * self.burst.saturating_sub(1)
    }
}

/// How often a table drops the keys whose bucket is full again: often
/// enough to forget addresses soon, rarely enough that a table full of keys
/// still counting refuses a new one without going through them all.
pub const PURGE_EVERY: Duration = Duration::from_secs(10);

/// A limit for many keys, bounded in memory.
#[derive(Debug)]
pub struct Table<K> {
    rate: Rate,
    max: usize,
    /// When each key's bucket is full again; a time past is no information.
    full_at: HashMap<K, Instant>,
    purged_at: Option<Instant>,
}

impl<K: Eq + Hash> Table<K> {
    pub fn new(rate: Rate, max: usize) -> Self {
        Self {
            rate,
            max,
            full_at: HashMap::new(),
            purged_at: None,
        }
    }

    /// Takes one request for `key`, or says how long to wait before one
    /// goes through. When the table is full of keys still counting, a new
    /// key is refused: only an attack from more addresses than `max` gets
    /// there.
    pub fn take(&mut self, key: K, now: Instant) -> Result<(), Duration> {
        if self.purged_at.is_none_or(|at| now >= at + PURGE_EVERY) {
            self.full_at.retain(|_, full_at| *full_at > now);
            self.purged_at = Some(now);
        }
        let full_at = self.full_at.get(&key).copied();
        let from = full_at.map_or(now, |full_at| full_at.max(now));
        let limit = now + self.rate.tolerance();
        if from > limit {
            return Err(from - limit);
        }
        if full_at.is_none() && self.full_at.len() >= self.max {
            return Err(self.rate.every);
        }
        self.full_at.insert(key, from + self.rate.every);
        Ok(())
    }

    #[cfg(test)]
    fn len(&self) -> usize {
        self.full_at.len()
    }
}

/// Least time between two log lines about the same thing.
const LOG_EVERY: Duration = Duration::from_secs(60);

/// Counts events, and says when to log them with how many there were.
#[derive(Debug, Default)]
pub struct Throttled {
    logged_at: Option<Instant>,
    pending: u64,
}

impl Throttled {
    pub fn note(&mut self, now: Instant) -> Option<u64> {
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

/// Whole seconds for `Retry-After`, rounded up, and at least 1.
pub fn retry_after_seconds(wait: Duration) -> u64 {
    let seconds = wait.as_secs() + u64::from(wait.subsec_nanos() > 0);
    seconds.max(1)
}

/// Who a request counts against: an IPv4 address, or the /64 prefix of an
/// IPv6 one, since a single subscriber gets a whole /64. Its `Debug` hides
/// the address, so it cannot reach a log by mistake.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub enum ClientKey {
    V4(u32),
    V6(u64),
}

impl From<IpAddr> for ClientKey {
    fn from(ip: IpAddr) -> Self {
        // `::ffff:a.b.c.d` is the IPv4 address it carries.
        match ip.to_canonical() {
            IpAddr::V4(v4) => Self::V4(v4.to_bits()),
            IpAddr::V6(v6) => {
                let prefix = v6.to_bits() >> 64;
                // The shift leaves 64 bits.
                Self::V6(u64::try_from(prefix).unwrap_or(u64::MAX))
            }
        }
    }
}

impl fmt::Debug for ClientKey {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("ClientKey(..)")
    }
}

/// Where the client's address is read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ClientIp {
    /// The connection's peer: no proxy in front.
    Connection,
    /// A header the proxy in front sets, holding one address
    /// (`X-Real-IP` on Railway). Trusted only when configured: a client
    /// can send any header it likes.
    Header(HeaderName),
}

/// The address a request counts against, and whether the configured
/// header was missing or unreadable (the connection's address is used
/// then, which behind a proxy is the proxy's). The header sent twice is
/// unreadable: a proxy that adds its own value rather than replace the
/// client's would otherwise let the client pick its key.
pub fn client_address(source: &ClientIp, headers: &HeaderMap, peer: IpAddr) -> (IpAddr, bool) {
    let ClientIp::Header(name) = source else {
        return (peer, false);
    };
    let mut values = headers.get_all(name).iter();
    let read = values
        .next()
        .filter(|_| values.next().is_none())
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.trim().parse::<IpAddr>().ok());
    match read {
        Some(ip) => (ip, false),
        None => (peer, true),
    }
}

#[cfg(test)]
mod tests {
    use std::net::{Ipv4Addr, Ipv6Addr};

    use axum::http::HeaderValue;

    use super::*;

    const SECOND: Duration = Duration::from_secs(1);

    fn table(burst: u32, max: usize) -> Table<u8> {
        Table::new(
            Rate {
                every: Duration::from_secs(6),
                burst,
            },
            max,
        )
    }

    #[test]
    fn a_burst_goes_through_then_one_request_per_period() {
        let mut limit = table(3, 10);
        let start = Instant::now();
        for _ in 0..3 {
            assert_eq!(limit.take(1, start), Ok(()));
        }
        assert_eq!(limit.take(1, start), Err(6 * SECOND));
        // Another key has its own bucket.
        assert_eq!(limit.take(2, start), Ok(()));

        assert_eq!(limit.take(1, start + 5 * SECOND), Err(SECOND));
        assert_eq!(limit.take(1, start + 6 * SECOND), Ok(()));
        assert_eq!(limit.take(1, start + 6 * SECOND), Err(6 * SECOND));
    }

    #[test]
    fn a_refused_request_costs_nothing() {
        let mut limit = table(1, 10);
        let start = Instant::now();
        assert_eq!(limit.take(1, start), Ok(()));
        for _ in 0..100 {
            assert!(limit.take(1, start + SECOND).is_err());
        }
        assert_eq!(limit.take(1, start + 6 * SECOND), Ok(()));
    }

    #[test]
    fn an_idle_key_gets_its_whole_burst_back() {
        let mut limit = table(3, 10);
        let start = Instant::now();
        for _ in 0..3 {
            limit.take(1, start).unwrap();
        }
        let later = start + 60 * SECOND;
        for _ in 0..3 {
            assert_eq!(limit.take(1, later), Ok(()));
        }
        assert!(limit.take(1, later).is_err());
    }

    #[test]
    fn when_full_new_keys_wait_for_the_next_purge() {
        let mut limit = table(1, 2);
        let start = Instant::now();
        limit.take(1, start).unwrap();
        limit.take(2, start + 3 * SECOND).unwrap();

        // Key 1 is full again at 6 s, but stays until the next purge: key 3
        // is refused, keys already there are not.
        assert_eq!(limit.take(3, start + 7 * SECOND), Err(6 * SECOND));
        assert_eq!(limit.take(2, start + 9 * SECOND), Ok(()));
        assert_eq!(limit.len(), 2);

        // The purge at 10 s drops key 1: key 3 takes its place.
        assert_eq!(limit.take(3, start + PURGE_EVERY), Ok(()));
        assert_eq!(limit.len(), 2);
    }

    #[test]
    fn an_address_is_forgotten_soon_after_its_window() {
        let mut limit = table(1, 100);
        let start = Instant::now();
        limit.take(1, start).unwrap();
        // Key 1 is full again at 6 s; any request after the next purge
        // drops it, the table far from full.
        limit.take(2, start + 6 * SECOND + PURGE_EVERY).unwrap();
        assert_eq!(limit.len(), 1);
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

    #[test]
    fn retry_after_rounds_up_to_whole_seconds() {
        assert_eq!(retry_after_seconds(Duration::ZERO), 1);
        assert_eq!(retry_after_seconds(Duration::from_millis(1)), 1);
        assert_eq!(retry_after_seconds(SECOND), 1);
        assert_eq!(retry_after_seconds(Duration::from_millis(5_001)), 6);
        assert_eq!(retry_after_seconds(6 * SECOND), 6);
    }

    #[test]
    fn ipv6_addresses_of_one_subscriber_share_a_key() {
        let key = |ip: &str| ClientKey::from(ip.parse::<IpAddr>().unwrap());
        assert_eq!(key("2001:db8:1:2::1"), key("2001:db8:1:2:ffff::9"));
        assert_ne!(key("2001:db8:1:2::1"), key("2001:db8:1:3::1"));
        assert_eq!(key("::ffff:203.0.113.7"), key("203.0.113.7"));
        assert_ne!(key("203.0.113.7"), key("203.0.113.8"));
        assert_eq!(
            ClientKey::from(IpAddr::V4(Ipv4Addr::new(203, 0, 113, 7))),
            ClientKey::V4(0xCB00_7107)
        );
    }

    #[test]
    fn a_key_never_shows_its_address() {
        let ip = IpAddr::V6(Ipv6Addr::new(0x2001, 0xdb8, 0, 0, 0, 0, 0, 1));
        assert_eq!(format!("{:?}", ClientKey::from(ip)), "ClientKey(..)");
    }

    #[test]
    fn the_address_comes_from_the_header_only_when_configured() {
        let peer = IpAddr::V4(Ipv4Addr::new(10, 0, 0, 1));
        let mut headers = HeaderMap::new();
        headers.insert("x-real-ip", HeaderValue::from_static(" 203.0.113.7 "));
        let header = ClientIp::Header(HeaderName::from_static("x-real-ip"));

        assert_eq!(
            client_address(&ClientIp::Connection, &headers, peer),
            (peer, false)
        );
        assert_eq!(
            client_address(&header, &headers, peer),
            ("203.0.113.7".parse().unwrap(), false)
        );

        headers.insert(
            "x-real-ip",
            HeaderValue::from_static("203.0.113.7, 10.0.0.2"),
        );
        assert_eq!(client_address(&header, &headers, peer), (peer, true));
        headers.insert("x-real-ip", HeaderValue::from_static("198.51.100.9"));
        headers.append("x-real-ip", HeaderValue::from_static("203.0.113.7"));
        assert_eq!(client_address(&header, &headers, peer), (peer, true));
        headers.remove("x-real-ip");
        assert_eq!(client_address(&header, &headers, peer), (peer, true));
    }
}
