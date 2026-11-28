//! The GitHub client against a local fake: no network.

// Test helpers are not `#[test]` functions, so clippy.toml does not cover them.
#![allow(clippy::unwrap_used)]

#[path = "support/fake_github.rs"]
mod fake_github;

use std::sync::Mutex;
use std::time::Duration;

use fake_github::{FakeGithub, Reply, SHA, repo, tarball, tarball_path};
use server::github::{Descriptions, Endpoints, GithubClient, GithubError, RepoName};
use server::rate_limit::Rate;

const REPO_JSON: &str = include_str!("fixtures/github/repo.json");

const COMMITTED_AT: &str = "2026-11-20T09:15:00Z";

/// The last commit, as `GET /repos/o/r/commits?per_page=1` lists it.
fn commits_reply() -> Reply {
    Reply::Json(
        200,
        format!(
            r#"[{{"sha":"{SHA}","commit":{{"author":{{"date":"2026-11-19T18:00:00Z"}},"committer":{{"date":"{COMMITTED_AT}"}}}}}}]"#
        ),
    )
}

fn no_wait(_: Duration) {}

#[tokio::test]
async fn resolving_finds_the_last_commit_under_the_canonical_name() {
    let github = FakeGithub::start().await;
    github.on(
        "/repos/ExpressJS/Express",
        [Reply::Json(200, REPO_JSON.into())],
    );
    github.on("/repos/expressjs/express/commits", [commits_reply()]);

    let asked = RepoName::parse("ExpressJS/Express").unwrap();
    let snapshot = github.client(None).resolve(&asked).await.unwrap();

    assert_eq!(snapshot.repo.to_string(), "expressjs/express");
    assert_eq!(snapshot.default_branch, "master");
    assert_eq!(snapshot.sha, SHA);
    assert_eq!(snapshot.committed_at, COMMITTED_AT);
}

#[tokio::test]
async fn an_empty_commit_list_is_an_empty_repository() {
    let github = FakeGithub::start().await;
    github.on(
        "/repos/expressjs/express",
        [Reply::Json(200, REPO_JSON.into())],
    );
    github.on(
        "/repos/expressjs/express/commits",
        [Reply::Json(200, "[]".into())],
    );

    let express = RepoName::parse("expressjs/express").unwrap();
    let error = github.client(None).resolve(&express).await.unwrap_err();
    assert_eq!(error, GithubError::Empty);
}

#[tokio::test]
async fn a_commit_without_a_readable_date_is_refused() {
    let github = FakeGithub::start().await;
    github.on(
        "/repos/expressjs/express",
        [Reply::Json(200, REPO_JSON.into())],
    );
    let undated = format!(r#"[{{"sha":"{SHA}","commit":{{"committer":null}}}}]"#);
    github.on(
        "/repos/expressjs/express/commits",
        [Reply::Json(200, undated)],
    );

    let express = RepoName::parse("expressjs/express").unwrap();
    let error = github.client(None).resolve(&express).await.unwrap_err();
    assert!(matches!(error, GithubError::Unexpected(_)));
}

#[tokio::test]
async fn a_missing_repository_is_not_found() {
    let github = FakeGithub::start().await;
    let error = github.client(None).resolve(&repo()).await.unwrap_err();
    assert_eq!(error, GithubError::NotFound);
}

#[tokio::test]
async fn a_private_repository_is_not_found_either() {
    let github = FakeGithub::start().await;
    let private = REPO_JSON
        .replacen(r#""private": false"#, r#""private": true"#, 1)
        .replace("expressjs/express", "acme/harbor");
    assert_ne!(private, REPO_JSON);
    github.on("/repos/acme/harbor", [Reply::Json(200, private)]);
    github.on("/repos/acme/harbor/commits", [commits_reply()]);

    let error = github.client(None).resolve(&repo()).await.unwrap_err();
    assert_eq!(error, GithubError::NotFound);
    assert!(github.requests("/repos/acme/harbor/commits").is_empty());
}

#[tokio::test]
async fn a_repository_without_commits_is_empty() {
    let github = FakeGithub::start().await;
    github.on(
        "/repos/expressjs/express",
        [Reply::Json(200, REPO_JSON.into())],
    );
    let conflict = r#"{"message":"Git Repository is empty."}"#;
    github.on(
        "/repos/expressjs/express/commits",
        [Reply::Json(409, conflict.into())],
    );

    let express = RepoName::parse("expressjs/express").unwrap();
    let error = github.client(None).resolve(&express).await.unwrap_err();
    assert_eq!(error, GithubError::Empty);
}

#[tokio::test]
async fn a_repository_blocked_for_legal_reasons_is_not_found() {
    let github = FakeGithub::start().await;
    let blocked = r#"{"message":"Repository access blocked","block":{"reason":"dmca"}}"#;
    github.on("/repos/acme/harbor", [Reply::Json(451, blocked.into())]);

    let error = github.client(None).describe(&repo()).await.unwrap_err();

    assert_eq!(error, GithubError::NotFound);
    // Not tried again, as a failure would be.
    assert_eq!(github.requests("/repos/acme/harbor").len(), 1);
}

#[tokio::test]
async fn describing_reads_the_details_and_the_last_commit() {
    let github = FakeGithub::start().await;
    github.on(
        "/repos/ExpressJS/Express",
        [Reply::Json(200, REPO_JSON.into())],
    );
    github.on("/repos/expressjs/express/commits", [commits_reply()]);

    let asked = RepoName::parse("ExpressJS/Express").unwrap();
    let described = github.client(None).describe(&asked).await.unwrap();

    assert_eq!(described.repo.to_string(), "expressjs/express");
    assert_eq!(
        described.description.as_deref(),
        Some("Fast, unopinionated, minimalist web framework for node.")
    );
    assert_eq!(described.stars, 69583);
    assert_eq!(described.language.as_deref(), Some("JavaScript"));
    assert_eq!(described.default_branch, "master");
    let head = described.head.unwrap();
    assert_eq!(
        (head.sha.as_str(), head.committed_at.as_str()),
        (SHA, COMMITTED_AT)
    );
}

#[tokio::test]
async fn an_empty_repository_is_described_without_a_head() {
    let github = FakeGithub::start().await;
    let details = r#"{"full_name":"acme/harbor","private":false,"default_branch":"main",
        "description":"","stargazers_count":3,"language":null}"#;
    github.on("/repos/acme/harbor", [Reply::Json(200, details.into())]);
    github.on(
        "/repos/acme/harbor/commits",
        [Reply::Json(
            409,
            r#"{"message":"Git Repository is empty."}"#.into(),
        )],
    );

    let described = github.client(None).describe(&repo()).await.unwrap();

    assert_eq!(described.stars, 3);
    // An empty description reads as none.
    assert_eq!(described.description, None);
    assert_eq!(described.language, None);
    assert_eq!(described.head, None);
}

#[tokio::test]
async fn resolving_does_not_wait_out_a_rate_limit() {
    let github = FakeGithub::start().await;
    github.on(
        "/repos/acme/harbor",
        [Reply::Text {
            status: 403,
            content_type: "application/json",
            body: r#"{"message":"API rate limit exceeded"}"#.into(),
            headers: vec![("x-ratelimit-remaining", "0".into())],
        }],
    );

    let error = github.client(None).resolve(&repo()).await.unwrap_err();
    assert_eq!(error, GithubError::RateLimited);
    assert_eq!(github.requests("/repos/acme/harbor").len(), 1);
}

#[tokio::test]
async fn server_errors_are_retried_three_times() {
    let github = FakeGithub::start().await;
    github.on("/repos/acme/harbor", [Reply::text(502, "Bad Gateway")]);

    let error = github.client(None).resolve(&repo()).await.unwrap_err();
    assert_eq!(error, GithubError::Unavailable);
    assert_eq!(github.requests("/repos/acme/harbor").len(), 3);
}

#[tokio::test]
async fn a_server_error_then_an_answer_succeeds() {
    let github = FakeGithub::start().await;
    github.on(
        &tarball_path(),
        [
            Reply::text(503, "Unavailable"),
            Reply::Archive(tarball(&[])),
        ],
    );

    let response = github.client(None).tarball(&repo(), SHA, &no_wait).await;
    assert!(response.is_ok());
    assert_eq!(github.requests(&tarball_path()).len(), 2);
}

#[tokio::test]
async fn an_unreachable_github_is_unavailable() {
    let endpoints = Endpoints {
        api: "http://127.0.0.1:1".into(),
        codeload: "http://127.0.0.1:1".into(),
    };
    let client = GithubClient::with_endpoints(None, endpoints, fake_github::fast_retry()).unwrap();
    let error = client.resolve(&repo()).await.unwrap_err();
    assert_eq!(error, GithubError::Unavailable);
}

#[tokio::test]
async fn a_rate_limited_download_waits_then_resumes() {
    let github = FakeGithub::start().await;
    let limited = "429: This request was rate-limited due to too many requests from your network.";
    github.on(
        &tarball_path(),
        [Reply::text(429, limited), Reply::Archive(tarball(&[]))],
    );

    let waits = Mutex::new(Vec::new());
    let on_wait = |wait| waits.lock().unwrap().push(wait);
    let response = github.client(None).tarball(&repo(), SHA, &on_wait).await;

    assert!(response.is_ok());
    assert_eq!(*waits.lock().unwrap(), [Duration::from_millis(10)]);
}

#[tokio::test]
async fn a_rate_limit_announced_beyond_the_maximum_fails_at_once() {
    let github = FakeGithub::start().await;
    github.on(
        &tarball_path(),
        [Reply::Text {
            status: 429,
            content_type: "text/plain",
            body: "slow down".into(),
            headers: vec![("retry-after", "600".into())],
        }],
    );

    let waits = Mutex::new(Vec::new());
    let on_wait = |wait| waits.lock().unwrap().push(wait);
    let error = github
        .client(None)
        .tarball(&repo(), SHA, &on_wait)
        .await
        .unwrap_err();

    assert_eq!(error, GithubError::RateLimited);
    assert!(waits.lock().unwrap().is_empty());
}

#[tokio::test]
async fn a_download_that_never_answers_is_retried_then_unavailable() {
    let github = FakeGithub::start().await;
    github.on(&tarball_path(), [Reply::Stalled]);

    let error = github
        .client(None)
        .tarball(&repo(), SHA, &no_wait)
        .await
        .unwrap_err();
    assert_eq!(error, GithubError::Unavailable);
    assert_eq!(github.requests(&tarball_path()).len(), 3);
}

#[tokio::test]
async fn a_secondary_rate_limit_is_waited_out() {
    let github = FakeGithub::start().await;
    github.on(
        &tarball_path(),
        [
            Reply::Text {
                status: 403,
                content_type: "application/json",
                body: r#"{"message":"You have exceeded a secondary rate limit."}"#.into(),
                headers: vec![
                    ("retry-after", "0".into()),
                    ("x-ratelimit-remaining", "4999".into()),
                ],
            },
            Reply::Archive(tarball(&[])),
        ],
    );

    let waits = Mutex::new(Vec::new());
    let on_wait = |wait| waits.lock().unwrap().push(wait);
    let response = github.client(None).tarball(&repo(), SHA, &on_wait).await;

    assert!(response.is_ok());
    // An announced wait lasts 1 s at least
    assert_eq!(*waits.lock().unwrap(), [Duration::from_secs(1)]);
}

#[tokio::test]
async fn an_error_page_is_not_taken_for_an_archive() {
    let github = FakeGithub::start().await;
    github.on(
        &tarball_path(),
        [Reply::Text {
            status: 200,
            content_type: "text/html; charset=utf-8",
            body: "<html>Unicorn!</html>".into(),
            headers: Vec::new(),
        }],
    );

    let error = github
        .client(None)
        .tarball(&repo(), SHA, &no_wait)
        .await
        .unwrap_err();
    assert!(matches!(error, GithubError::Unexpected(_)));
}

#[tokio::test]
async fn the_token_goes_to_github_and_nowhere_else() {
    let github = FakeGithub::start().await;
    github.on("/repos/acme/harbor", [Reply::text(500, "boom")]);
    github.on(&tarball_path(), [Reply::Archive(tarball(&[]))]);
    let client = github.client(Some("ghp_secret_value"));

    let error = client.resolve(&repo()).await.unwrap_err();
    client.tarball(&repo(), SHA, &no_wait).await.unwrap();

    let bearer = Some("Bearer ghp_secret_value".to_owned());
    assert!(
        github
            .requests("/repos/acme/harbor")
            .iter()
            .all(|auth| *auth == bearer)
    );
    assert_eq!(github.requests(&tarball_path()), [bearer]);
    assert!(!format!("{client:?}").contains("ghp_secret_value"));
    assert!(!format!("{error:?} {error}").contains("ghp_secret_value"));
}

#[tokio::test]
async fn anonymous_requests_carry_no_authorization() {
    let github = FakeGithub::start().await;
    github.on(&tarball_path(), [Reply::Archive(tarball(&[]))]);
    github
        .client(None)
        .tarball(&repo(), SHA, &no_wait)
        .await
        .unwrap();
    assert_eq!(github.requests(&tarball_path()), [None]);
}

#[tokio::test]
async fn past_their_budget_fresh_descriptions_are_unavailable_without_asking() {
    let github = FakeGithub::start().await;
    let descriptions = Descriptions::with_budget(
        github.client(None),
        Rate {
            every: Duration::from_secs(3_600),
            burst: 2,
        },
    );
    let name = |n: usize| RepoName::parse(&format!("acme/repo-{n}")).unwrap();

    for n in 0..2 {
        assert_eq!(
            descriptions.describe(&name(n)).await.unwrap_err(),
            GithubError::NotFound
        );
    }
    let asked = github.total_requests();

    assert_eq!(
        descriptions.describe(&name(2)).await.unwrap_err(),
        GithubError::Unavailable
    );
    assert_eq!(github.total_requests(), asked);
    // A kept answer costs nothing, and is still given.
    assert_eq!(
        descriptions.describe(&name(0)).await.unwrap_err(),
        GithubError::NotFound
    );
    assert_eq!(github.total_requests(), asked);
}
