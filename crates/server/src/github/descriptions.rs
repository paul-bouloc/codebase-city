//! Repository descriptions, kept a minute in memory: a shared link opened
//! by many visitors costs GitHub two requests a minute, not two per visit.
//! The server's token has 5,000 requests an hour, shared with analyses.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::time::Instant;

use super::{Description, GithubClient, GithubError, RepoName};

/// How long a description is kept.
pub const KEPT_FOR: Duration = Duration::from_secs(60);
/// Descriptions kept at most per instance; the oldest go first.
pub const MAX_KEPT: usize = 10_000;

/// Describes repositories through a GitHub client, keeping each answer
/// [`KEPT_FOR`]. Missing repositories are kept too (a typo typed again);
/// failures are not.
#[derive(Debug, Clone)]
pub struct Descriptions {
    github: GithubClient,
    kept: Arc<Mutex<Kept>>,
}

impl Descriptions {
    pub fn new(github: GithubClient) -> Self {
        Self {
            github,
            kept: Arc::new(Mutex::new(Kept::new(KEPT_FOR, MAX_KEPT))),
        }
    }

    pub async fn describe(&self, repo: &RepoName) -> Result<Description, GithubError> {
        let key = repo.to_string().to_ascii_lowercase();
        if let Some(kept) = self.lock().get(&key, Instant::now()) {
            return kept;
        }
        let described = self.github.describe(repo).await;
        if matches!(described, Ok(_) | Err(GithubError::NotFound)) {
            self.lock().insert(key, described.clone(), Instant::now());
        }
        described
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Kept> {
        // A panic while holding the lock leaves a map still usable.
        self.kept
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

type Answer = Result<Description, GithubError>;

/// The answers kept, by lowercase name, with when each was got.
#[derive(Debug)]
struct Kept {
    kept_for: Duration,
    max: usize,
    answers: HashMap<String, (Instant, Answer)>,
}

impl Kept {
    fn new(kept_for: Duration, max: usize) -> Self {
        Self {
            kept_for,
            max,
            answers: HashMap::new(),
        }
    }

    fn get(&mut self, key: &str, now: Instant) -> Option<Answer> {
        let (got_at, answer) = self.answers.get(key)?;
        if now.duration_since(*got_at) < self.kept_for {
            return Some(answer.clone());
        }
        self.answers.remove(key);
        None
    }

    fn insert(&mut self, key: String, answer: Answer, now: Instant) {
        if self.answers.len() >= self.max && !self.answers.contains_key(&key) {
            let kept_for = self.kept_for;
            self.answers
                .retain(|_, (got_at, _)| now.duration_since(*got_at) < kept_for);
            // Still full: the oldest goes. A scan, but only when full.
            if self.answers.len() >= self.max {
                let oldest = self
                    .answers
                    .iter()
                    .min_by_key(|(_, (got_at, _))| *got_at)
                    .map(|(key, _)| key.clone());
                if let Some(oldest) = oldest {
                    self.answers.remove(&oldest);
                }
            }
        }
        self.answers.insert(key, (now, answer));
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
    fn an_answer_is_kept_for_a_while() {
        let mut kept = Kept::new(Duration::from_secs(60), 10);
        let start = Instant::now();
        kept.insert("acme/harbor".into(), found("acme/harbor"), start);

        let later = start + Duration::from_secs(59);
        assert_eq!(kept.get("acme/harbor", later), Some(found("acme/harbor")));
        assert_eq!(kept.get("acme/other", later), None);

        let expired = start + Duration::from_secs(60);
        assert_eq!(kept.get("acme/harbor", expired), None);
        assert!(kept.answers.is_empty());
    }

    #[test]
    fn when_full_the_expired_then_the_oldest_go() {
        let mut kept = Kept::new(Duration::from_secs(60), 3);
        let start = Instant::now();
        let at = |seconds| start + Duration::from_secs(seconds);
        kept.insert("a/old".into(), found("a/old"), at(0));
        kept.insert("a/one".into(), found("a/one"), at(30));
        kept.insert("a/two".into(), found("a/two"), at(40));

        // `a/old` has expired: it alone goes.
        kept.insert("a/three".into(), found("a/three"), at(61));
        let mut names: Vec<&str> = kept.answers.keys().map(String::as_str).collect();
        names.sort_unstable();
        assert_eq!(names, ["a/one", "a/three", "a/two"]);

        // None has expired: the oldest, `a/one`, goes.
        kept.insert("a/four".into(), found("a/four"), at(62));
        assert_eq!(kept.answers.len(), 3);
        assert!(!kept.answers.contains_key("a/one"));

        // Replacing a kept answer removes nothing.
        kept.insert("a/two".into(), Err(GithubError::NotFound), at(63));
        assert_eq!(kept.answers.len(), 3);
        assert_eq!(kept.get("a/two", at(63)), Some(Err(GithubError::NotFound)));
    }
}
