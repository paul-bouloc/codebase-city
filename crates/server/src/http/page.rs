//! The web app's `index.html`, for every path that is not a file. A
//! repository's page with a city gets the tags the networks read to unfold
//! a link (Open Graph, X), since their robots do not run the app: its name,
//! its numbers and the social preview of its commit.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::header::{CACHE_CONTROL, CONTENT_TYPE};
use axum::http::{HeaderValue, Method, StatusCode};
use axum::response::{IntoResponse, Response};

use super::AppState;
use super::repos::commit_sha;
use crate::github::RepoName;
use crate::preview::{self, text::escape};
use crate::store::results::{self, Shown};

/// What the page handler needs beside the application's state.
#[derive(Clone)]
pub struct Pages {
    pub state: AppState,
    pub web_dir: Arc<PathBuf>,
}

impl Pages {
    pub fn new(state: AppState, web_dir: &Path) -> Self {
        Self {
            state,
            web_dir: Arc::new(web_dir.to_path_buf()),
        }
    }
}

/// `index.html`, read on each request as the files beside it are, with the
/// tags of a repository's city when the path names one.
pub async fn page(State(pages): State<Pages>, request: Request) -> Response {
    if !matches!(*request.method(), Method::GET | Method::HEAD) {
        return StatusCode::METHOD_NOT_ALLOWED.into_response();
    }
    // Counted before anything is read; past its address's limit, the page
    // is still served, without tags.
    // A missing file of the app's own folders (an old `/assets/…` after a
    // deployment) is not a repository.
    let asked = repository(request.uri().path())
        .filter(|asked| !pages.web_dir.join(asked.repo.owner()).is_dir())
        .filter(|_| pages.state.limits.take_page(&request));
    drop(request);
    let Ok(index) = tokio::fs::read_to_string(pages.web_dir.join("index.html")).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let html = match asked {
        Some(asked) => match shown(&pages.state, &asked).await {
            Some(shown) => with_tags(&index, &tags(pages.state.auth.origin(), &asked, &shown)),
            None => index,
        },
        None => index,
    };
    let mut response = Response::new(Body::from(html));
    let headers = response.headers_mut();
    headers.insert(
        CONTENT_TYPE,
        HeaderValue::from_static("text/html; charset=utf-8"),
    );
    headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    response
}

/// A repository's page, as the web app routes it: `/owner/repo`, or
/// `/owner/repo/at/{sha}` for one commit.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Asked {
    repo: RepoName,
    sha: Option<String>,
}

fn repository(path: &str) -> Option<Asked> {
    let segments: Vec<&str> = path.trim_start_matches('/').split('/').collect();
    let (owner, name, sha) = match segments[..] {
        [owner, name] => (owner, name, None),
        [owner, name, "at", sha] => (owner, name, Some(commit_sha(sha)?)),
        _ => return None,
    };
    let repo = RepoName::parse(&format!("{owner}/{name}")).ok()?;
    Some(Asked { repo, sha })
}

/// The city the page shows, if any. When the database fails or is slow,
/// the page is still served, without tags.
async fn shown(state: &AppState, asked: &Asked) -> Option<Shown> {
    let read = async {
        match &asked.sha {
            Some(sha) => results::shown_at(&state.pool, &asked.repo, sha).await,
            None => results::latest_shown(&state.pool, &asked.repo).await,
        }
    };
    match tokio::time::timeout(PAGE_READ, read).await {
        Ok(Ok(shown)) => shown,
        Ok(Err(error)) => {
            tracing::warn!(%error, "could not read a page's city");
            None
        }
        Err(_) => {
            tracing::warn!("a page's city took too long to read");
            None
        }
    }
}

/// How long a page waits for its city before it is served without tags.
const PAGE_READ: Duration = Duration::from_millis(500);

/// The tags of a city's page. Its address is the one asked for: the latest
/// city for `/owner/repo`, this commit for `/at/{sha}`; its image is always
/// the commit's, so a network that keeps it never shows an old one.
fn tags(origin: &str, asked: &Asked, shown: &Shown) -> String {
    let repo = &shown.repo;
    let title = format!("{repo} · Codebase City");
    let description = shown.summary.map_or_else(
        || format!("{repo} as a city of islands. Take the tour."),
        |summary| summary.description(),
    );
    let url = match &asked.sha {
        Some(sha) => format!("{origin}/{repo}/at/{sha}"),
        None => format!("{origin}/{repo}"),
    };
    let image = format!("{origin}/api/cities/{repo}/at/{}/preview.png", shown.sha);
    let alt = format!("Map of {repo} as an archipelago");
    let meta = |key: &str, name: &str, content: &str| {
        format!(r#"<meta {key}="{name}" content="{}" />"#, escape(content))
    };
    [
        format!("<title>{}</title>", escape(&title)),
        meta("name", "description", &description),
        meta("property", "og:type", "website"),
        meta("property", "og:site_name", "Codebase City"),
        meta("property", "og:title", &title),
        meta("property", "og:description", &description),
        meta("property", "og:url", &url),
        meta("property", "og:image", &image),
        meta("property", "og:image:type", "image/png"),
        meta("property", "og:image:width", &preview::WIDTH.to_string()),
        meta("property", "og:image:height", &preview::HEIGHT.to_string()),
        meta("property", "og:image:alt", &alt),
        meta("name", "twitter:card", "summary_large_image"),
    ]
    .join("\n    ")
}

/// The page with its `<title>` replaced by the tags; unchanged without one.
fn with_tags(index: &str, tags: &str) -> String {
    let Some(start) = index.find("<title>") else {
        return index.to_owned();
    };
    let Some(end) = index[start..].find("</title>") else {
        return index.to_owned();
    };
    let end = start + end + "</title>".len();
    format!("{}{tags}{}", &index[..start], &index[end..])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::preview::Summary;

    const SHA: &str = "0123456789abcdef0123456789abcdef01234567";

    fn asked(path: &str) -> Option<(String, Option<String>)> {
        repository(path).map(|asked| (asked.repo.to_string(), asked.sha))
    }

    #[test]
    fn repository_pages_are_recognised() {
        assert_eq!(asked("/acme/harbor"), Some(("acme/harbor".into(), None)));
        assert_eq!(
            asked(&format!("/acme/harbor/at/{}", SHA.to_uppercase())),
            Some(("acme/harbor".into(), Some(SHA.into())))
        );
        for other in [
            "/",
            "/account",
            "/acme",
            "/acme/harbor/",
            "/acme/harbor/at",
            "/acme/harbor/at/0123456",
            "/acme/harbor/tree/main",
            "/acme/har bor",
            "/a/b/c",
        ] {
            assert_eq!(asked(other), None, "{other}");
        }
    }

    fn shown(summary: Option<Summary>) -> Shown {
        Shown {
            repo: RepoName::parse("Acme/harbor").unwrap(),
            sha: SHA.into(),
            summary,
        }
    }

    #[test]
    fn a_city_tells_its_name_numbers_and_image() {
        let asked = repository("/acme/harbor").unwrap();
        let summary = Summary {
            files: 15_212,
            islands: 6,
            layers: 5,
        };
        let tags = tags("https://city.example", &asked, &shown(Some(summary)));
        for expected in [
            "<title>Acme/harbor · Codebase City</title>",
            r#"<meta property="og:title" content="Acme/harbor · Codebase City" />"#,
            r#"<meta name="description" content="15,212 files, 6 islands, 5 layers. Take the tour." />"#,
            r#"<meta property="og:url" content="https://city.example/Acme/harbor" />"#,
            &format!(
                r#"<meta property="og:image" content="https://city.example/api/cities/Acme/harbor/at/{SHA}/preview.png" />"#
            ),
            r#"<meta property="og:image:width" content="1200" />"#,
            r#"<meta property="og:image:height" content="630" />"#,
            r#"<meta name="twitter:card" content="summary_large_image" />"#,
        ] {
            assert!(tags.contains(expected), "{expected}\n{tags}");
        }
    }

    #[test]
    fn a_commit_s_page_is_its_own_address() {
        let asked = repository(&format!("/acme/harbor/at/{SHA}")).unwrap();
        let tags = tags("https://city.example", &asked, &shown(None));
        assert!(tags.contains(&format!(
            r#"<meta property="og:url" content="https://city.example/Acme/harbor/at/{SHA}" />"#
        )));
        assert!(tags.contains(
            r#"<meta property="og:description" content="Acme/harbor as a city of islands. Take the tour." />"#
        ));
    }

    #[test]
    fn the_tags_take_the_place_of_the_title() {
        let index = "<head>\n    <title>Codebase City</title>\n  </head><body></body>";
        assert_eq!(
            with_tags(index, "<title>x</title>"),
            "<head>\n    <title>x</title>\n  </head><body></body>"
        );
        assert_eq!(
            with_tags("<head></head>", "<title>x</title>"),
            "<head></head>"
        );
    }
}
