//! Who opened a city today, without knowing who they are: a visit leaves a
//! fingerprint, a hash of the client's address, its browser, the city and a
//! salt drawn each UTC day. Fingerprints and salt live in memory and go at
//! the end of the day; only a count per city and day reaches the database
//! (see [`crate::store::views`]). A restart draws a new salt: a visitor back
//! the same day may count twice. An address counts a few browsers per city
//! and day, not more: a client that changes its `User-Agent` at each request
//! cannot swell a city's views.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use ring::digest::{Context, SHA256};
use ring::rand::{SecureRandom, SystemRandom};

use crate::github::RepoName;
use crate::rate_limit::ClientKey;

/// Fingerprints kept per day: past them, no visit counts until the next day.
/// Below the 917,504 a table of 2^20 buckets holds, so neither table grows
/// to 2^21: at 16 or 17 bytes an entry, both stay near 35 MB.
const MAX_FINGERPRINTS: usize = 900_000;

/// Browsers counted per address, city and day: a household or an office
/// shares an address.
const MAX_BROWSERS: u8 = 3;

const SECONDS_PER_DAY: u64 = 24 * 60 * 60;

/// The first half of a SHA-256: no two of a day's visits share one by chance.
type Fingerprint = [u8; 16];

/// The visits of the day, shared by the requests of one instance.
#[derive(Clone, Default)]
pub struct Views {
    day: Arc<Mutex<Option<Day>>>,
}

struct Day {
    /// Days since the Unix epoch, UTC.
    number: u64,
    salt: [u8; 32],
    seen: HashSet<Fingerprint>,
    /// Browsers counted per address and city: one entry per fingerprint at
    /// most, so no more than [`MAX_FINGERPRINTS`].
    browsers: HashMap<Fingerprint, u8>,
    full_noted: bool,
}

impl Views {
    /// Whether this is the first time today this client opens this city:
    /// the visit then counts.
    pub fn first_today(&self, client: ClientKey, user_agent: &[u8], repo: &RepoName) -> bool {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |since| since.as_secs());
        self.first_on(now / SECONDS_PER_DAY, client, user_agent, repo)
    }

    fn first_on(&self, number: u64, client: ClientKey, user_agent: &[u8], repo: &RepoName) -> bool {
        let mut day = self.day.lock().unwrap_or_else(PoisonError::into_inner);
        if day.as_ref().is_none_or(|day| day.number != number) {
            let mut salt = [0; 32];
            if SystemRandom::new().fill(&mut salt).is_err() {
                tracing::warn!("no randomness for the salt of the views: not counting");
                *day = None;
                return false;
            }
            *day = Some(Day {
                number,
                salt,
                seen: HashSet::new(),
                browsers: HashMap::new(),
                full_noted: false,
            });
        }
        let Some(day) = day.as_mut() else {
            return false;
        };
        let visitor = fingerprint(&day.salt, client, Some(user_agent), repo);
        if day.seen.contains(&visitor) {
            return false;
        }
        let address = fingerprint(&day.salt, client, None, repo);
        if day.browsers.get(&address).copied().unwrap_or(0) >= MAX_BROWSERS {
            return false;
        }
        if day.seen.len() >= MAX_FINGERPRINTS {
            if !day.full_noted {
                day.full_noted = true;
                tracing::warn!("too many visitors today: views stop counting until tomorrow");
            }
            return false;
        }
        *day.browsers.entry(address).or_insert(0) += 1;
        day.seen.insert(visitor)
    }
}

/// A visitor's fingerprint for a city, or without `user_agent` the address's,
/// whatever its browser.
fn fingerprint(
    salt: &[u8; 32],
    client: ClientKey,
    user_agent: Option<&[u8]>,
    repo: &RepoName,
) -> Fingerprint {
    let mut context = Context::new(&SHA256);
    context.update(salt);
    context.update(if user_agent.is_some() { b"v" } else { b"a" });
    match client {
        ClientKey::V4(address) => {
            context.update(b"4");
            context.update(&address.to_be_bytes());
        }
        ClientKey::V6(prefix) => {
            context.update(b"6");
            context.update(&prefix.to_be_bytes());
        }
    }
    // Lengths first, so no two fields run into each other.
    for field in [
        user_agent.unwrap_or_default(),
        repo.owner().to_lowercase().as_bytes(),
        repo.name().to_lowercase().as_bytes(),
    ] {
        context.update(&(field.len() as u64).to_be_bytes());
        context.update(field);
    }
    let mut out = [0; 16];
    out.copy_from_slice(&context.finish().as_ref()[..16]);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn repo(name: &str) -> RepoName {
        RepoName::parse(name).unwrap()
    }

    const HOME: ClientKey = ClientKey::V4(0xCB00_7107);
    const OFFICE: ClientKey = ClientKey::V4(0xCB00_7108);

    #[test]
    fn a_visitor_counts_once_a_day_per_city() {
        let views = Views::default();
        let harbor = repo("acme/harbor");
        assert!(views.first_on(10, HOME, b"Firefox", &harbor));
        assert!(!views.first_on(10, HOME, b"Firefox", &harbor));
        assert!(!views.first_on(10, HOME, b"Firefox", &repo("ACME/Harbor")));
        assert!(views.first_on(10, HOME, b"Firefox", &repo("acme/quay")));
        assert!(views.first_on(10, HOME, b"Safari", &harbor));
        assert!(views.first_on(10, OFFICE, b"Firefox", &harbor));
        assert!(views.first_on(11, HOME, b"Firefox", &harbor));
        assert!(!views.first_on(11, HOME, b"Firefox", &harbor));
    }

    #[test]
    fn an_address_counts_a_few_browsers_per_city() {
        let views = Views::default();
        let harbor = repo("acme/harbor");
        for agent in [b"a".as_slice(), b"b", b"c"] {
            assert!(views.first_on(10, HOME, agent, &harbor));
        }
        assert!(!views.first_on(10, HOME, b"d", &harbor));
        // Another city, another address, another day: counted.
        assert!(views.first_on(10, HOME, b"d", &repo("acme/quay")));
        assert!(views.first_on(10, OFFICE, b"d", &harbor));
        assert!(views.first_on(11, HOME, b"d", &harbor));
    }

    #[test]
    fn a_new_day_forgets_the_old_one() {
        let views = Views::default();
        let harbor = repo("acme/harbor");
        assert!(views.first_on(10, HOME, b"Firefox", &harbor));
        assert!(views.first_on(11, HOME, b"Firefox", &harbor));
        let day = views.day.lock().unwrap();
        assert_eq!(day.as_ref().unwrap().seen.len(), 1);
    }

    #[test]
    fn fields_do_not_run_into_each_other() {
        let salt = [7; 32];
        assert_ne!(
            fingerprint(&salt, HOME, Some(b"ab"), &repo("c/d")),
            fingerprint(&salt, HOME, Some(b"a"), &repo("bc/d"))
        );
        assert_ne!(
            fingerprint(&salt, ClientKey::V4(1), Some(b""), &repo("a/b")),
            fingerprint(&salt, ClientKey::V6(1), Some(b""), &repo("a/b"))
        );
        assert_ne!(
            fingerprint(&salt, HOME, Some(b""), &repo("a/b")),
            fingerprint(&salt, HOME, None, &repo("a/b"))
        );
    }
}
