//! Repository descriptions, kept a minute in memory: a shared link opened
//! by many visitors costs GitHub two requests a minute, not two per visit.
//! The server's token has 5,000 requests an hour, shared with analyses:
//! past a budget of fresh descriptions, GitHub counts as unavailable, so
//! that names drawn at random from many addresses cannot spend it all.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::time::Instant;

use super::{Description, GithubClient, GithubError, RepoName, RetryPolicy};
use crate::rate_limit::{Rate, Table, Throttled};

/// How long a description, or a missing repository, is kept.
const KEPT_FOR: Duration = Duration::from_secs(60);
/// How long a failure is kept: during an outage, visitors get the answer at
/// once instead of each waiting for GitHub again.
const FAILURE_KEPT_FOR: Duration = Duration::from_secs(10);
/// The longest a description may take, both requests and their tries
/// included, beyond which GitHub counts as unavailable.
const BUDGET: Duration = Duration::from_secs(10);
/// Answers kept at most per instance; the first to expire go first.
const MAX_KEPT: usize = 10_000;
/// Fresh descriptions an hour, 1,500 (3,000 requests), 100 at once: 2,000
/// requests are left for analyses and signing in. Cached answers are free.
pub const BUDGET_RATE: Rate = Rate {
    every: Duration::from_millis(2_400),
    burst: 100,
};

/// Describes repositories for pages, keeping each description and each
/// missing repository a minute, and each failure 10 seconds. Someone is
/// waiting: GitHub is tried twice at most, within 10 seconds in all.
#[derive(Debug, Clone)]
pub struct Descriptions {
    github: GithubClient,
    kept: Arc<Mutex<Kept>>,
    budget: Arc<Mutex<Budget>>,
}

/// The fresh descriptions this instance may still ask GitHub for.
#[derive(Debug)]
struct Budget {
    table: Table<()>,
    spent: Throttled,
}

impl Descriptions {
    pub fn new(github: GithubClient) -> Self {
        Self::with_budget(github, BUDGET_RATE)
    }

    /// With another budget of fresh descriptions, for tests.
    pub fn with_budget(github: GithubClient, budget: Rate) -> Self {
        Self {
            github: github.with_retry(RetryPolicy::for_pages()),
            kept: Arc::new(Mutex::new(Kept::new(MAX_KEPT))),
            budget: Arc::new(Mutex::new(Budget {
                table: Table::new(budget, 1),
                spent: Throttled::default(),
            })),
        }
    }

    pub async fn describe(&self, repo: &RepoName) -> Result<Description, GithubError> {
        let key = repo.to_string().to_ascii_lowercase();
        if let Some(kept) = self.lock().get(&key, Instant::now()) {
            return kept;
        }
        if !self.within_budget() {
            // Not kept: the next visitor may find the budget back.
            return Err(GithubError::Unavailable);
        }
        let described = tokio::time::timeout(BUDGET, self.github.describe(repo))
            .await
            .unwrap_or(Err(GithubError::Unavailable));
        let kept_for = kept_for(&described);
        self.lock()
            .insert(key, described.clone(), Instant::now(), kept_for);
        described
    }

    fn within_budget(&self) -> bool {
        let now = Instant::now();
        // A panic while holding the lock leaves the budget still usable.
        let mut budget = self
            .budget
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if budget.table.take((), now).is_ok() {
            return true;
        }
        if let Some(refused) = budget.spent.note(now) {
            tracing::warn!(
                refused,
                "the budget of fresh repository descriptions is spent"
            );
        }
        false
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Kept> {
        // A panic while holding the lock leaves a map still usable.
        self.kept
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

type Answer = Result<Description, GithubError>;

fn kept_for(answer: &Answer) -> Duration {
    match answer {
        Ok(_) | Err(GithubError::NotFound) => KEPT_FOR,
        Err(_) => FAILURE_KEPT_FOR,
    }
}

/// The answers kept, by lowercase name, with when each expires.
#[derive(Debug)]
struct Kept {
    max: usize,
    answers: HashMap<String, (Instant, Answer)>,
}

impl Kept {
    fn new(max: usize) -> Self {
        Self {
            max,
            answers: HashMap::new(),
        }
    }

    fn get(&mut self, key: &str, now: Instant) -> Option<Answer> {
        let (expires_at, answer) = self.answers.get(key)?;
        if now < *expires_at {
            return Some(answer.clone());
        }
        self.answers.remove(key);
        None
    }

    fn insert(&mut self, key: String, answer: Answer, now: Instant, kept_for: Duration) {
        if self.answers.len() >= self.max && !self.answers.contains_key(&key) {
            self.answers.retain(|_, (expires_at, _)| now < *expires_at);
            // Still full: the first to expire goes. A scan, but only when full.
            if self.answers.len() >= self.max {
                let first = self
                    .answers
                    .iter()
                    .min_by_key(|(_, (expires_at, _))| *expires_at)
                    .map(|(key, _)| key.clone());
                if let Some(first) = first {
                    self.answers.remove(&first);
                }
            }
        }
        self.answers.insert(key, (now + kept_for, answer));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn found(name: &str) -> Answer {
        Ok(Description {
            repo: RepoName::parse(name).unwrap(),
            description: None,
            stars: 0,
            language: None,
            default_branch: "main".into(),
            head: None,
        })
    }

    #[test]
    fn an_answer_is_kept_until_it_expires() {
        let mut kept = Kept::new(10);
        let start = Instant::now();
        kept.insert(
            "acme/harbor".into(),
            found("acme/harbor"),
            start,
            Duration::from_secs(60),
        );

        let later = start + Duration::from_secs(59);
        assert_eq!(kept.get("acme/harbor", later), Some(found("acme/harbor")));
        assert_eq!(kept.get("acme/other", later), None);

        let expired = start + Duration::from_secs(60);
        assert_eq!(kept.get("acme/harbor", expired), None);
        assert!(kept.answers.is_empty());
    }

    #[test]
    fn failures_are_kept_less_long() {
        assert_eq!(kept_for(&found("acme/harbor")), KEPT_FOR);
        assert_eq!(kept_for(&Err(GithubError::NotFound)), KEPT_FOR);
        for failure in [
            GithubError::Unavailable,
            GithubError::RateLimited,
            GithubError::Unexpected("status 500".into()),
        ] {
            assert_eq!(kept_for(&Err(failure)), FAILURE_KEPT_FOR);
        }
    }

    /// Two requests, each tried at most twice, fit in the budget only if the
    /// tries wait little; the budget cuts what remains.
    #[test]
    fn a_description_waits_ten_seconds_at_most() {
        let policy = RetryPolicy::for_pages();
        let per_request = policy.response_timeout * policy.attempts + policy.backoff;
        assert!(per_request <= BUDGET, "{per_request:?}");
        assert_eq!(BUDGET, Duration::from_secs(10));
    }

    #[test]
    fn the_budget_leaves_two_thousand_requests_an_hour() {
        let hour = Duration::from_secs(3_600);
        let per_hour = hour.as_millis() / BUDGET_RATE.every.as_millis();
        // Two requests per description, out of 5,000 an hour.
        assert_eq!(5_000 - 2 * per_hour, 2_000);
    }

    #[test]
    fn when_full_the_expired_then_the_first_to_expire_go() {
        let mut kept = Kept::new(3);
        let start = Instant::now();
        let at = |seconds| start + Duration::from_secs(seconds);
        let minute = Duration::from_secs(60);
        kept.insert("a/old".into(), found("a/old"), at(0), minute);
        kept.insert("a/one".into(), found("a/one"), at(30), minute);
        kept.insert("a/two".into(), found("a/two"), at(40), minute);

        // `a/old` has expired: it alone goes.
        kept.insert("a/three".into(), found("a/three"), at(61), minute);
        let mut names: Vec<&str> = kept.answers.keys().map(String::as_str).collect();
        names.sort_unstable();
        assert_eq!(names, ["a/one", "a/three", "a/two"]);

        // None has expired: the first to expire, `a/one`, goes.
        kept.insert("a/four".into(), found("a/four"), at(62), minute);
        assert_eq!(kept.answers.len(), 3);
        assert!(!kept.answers.contains_key("a/one"));

        // Replacing a kept answer removes nothing.
        kept.insert("a/two".into(), Err(GithubError::NotFound), at(63), minute);
        assert_eq!(kept.answers.len(), 3);
        assert_eq!(kept.get("a/two", at(63)), Some(Err(GithubError::NotFound)));
    }
}
