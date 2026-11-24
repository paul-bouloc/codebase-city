//! Where a sign-in sends the browser back: a path on this site, never
//! another one.

/// Longest path kept; a longer one sends the browser home.
const MAX_LEN: usize = 512;

/// A path of this site, checked so a redirect to it stays on the site.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReturnTo(String);

impl ReturnTo {
    pub fn home() -> Self {
        Self("/".to_owned())
    }

    /// Keeps a relative path of this origin, or falls back to `/`. Refused:
    /// anything not starting with a single `/` (`//host` and `/\host` lead
    /// to another site), backslashes, characters outside printable ASCII,
    /// which the web app encodes, and `.` or `..` segments: `/..//host`
    /// stays on the site, but leaves `//host` as the page's path.
    pub fn parse(value: Option<&str>) -> Self {
        value
            .filter(|path| is_local_path(path))
            .map_or_else(Self::home, |path| Self(path.to_owned()))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// The path with `signin=<outcome>` added to its query, before any
    /// fragment, so the web app can say how the sign-in went.
    pub fn with_outcome(&self, outcome: &str) -> String {
        let (path, fragment) = match self.0.split_once('#') {
            Some((path, fragment)) => (path, Some(fragment)),
            None => (self.0.as_str(), None),
        };
        let separator = if path.contains('?') { '&' } else { '?' };
        let mut url = format!("{path}{separator}signin={outcome}");
        if let Some(fragment) = fragment {
            url.push('#');
            url.push_str(fragment);
        }
        url
    }
}

fn is_local_path(path: &str) -> bool {
    path.len() <= MAX_LEN
        && path.starts_with('/')
        && !path.starts_with("//")
        && path
            .bytes()
            .all(|byte| (0x21..=0x7e).contains(&byte) && byte != b'\\')
        && !has_dot_segment(path)
}

/// A `.` or `..` segment in the path, before any query or fragment, also
/// written `%2e`.
fn has_dot_segment(path: &str) -> bool {
    let end = path.find(['?', '#']).unwrap_or(path.len());
    path[..end].split('/').any(|segment| {
        let segment = segment.to_ascii_lowercase().replace("%2e", ".");
        segment == "." || segment == ".."
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_paths_are_kept() {
        for path in [
            "/",
            "/acme/harbor",
            "/build/acme/harbor?start",
            "/acme/harbor#file=src%2Fmain.ts",
            "/a..b/.c/d.",
            "/a?x=../..#..",
        ] {
            assert_eq!(ReturnTo::parse(Some(path)).as_str(), path);
        }
    }

    #[test]
    fn anything_else_goes_home() {
        let long = format!("/{}", "a".repeat(MAX_LEN));
        for path in [
            "",
            "acme/harbor",
            "https://evil.example",
            "//evil.example",
            "/\\evil.example",
            "/a\\b",
            "/a b",
            "/a\nb",
            "/..//evil.example",
            "/%2e%2e//evil.example",
            "/%2E./x",
            "/a/./b",
            "/a/..",
            "/caf\u{e9}",
            long.as_str(),
        ] {
            assert_eq!(ReturnTo::parse(Some(path)), ReturnTo::home(), "{path:?}");
        }
        assert_eq!(ReturnTo::parse(None), ReturnTo::home());
    }

    #[test]
    fn the_outcome_goes_in_the_query_before_the_fragment() {
        let outcome = |path| ReturnTo::parse(Some(path)).with_outcome("failed");
        assert_eq!(outcome("/"), "/?signin=failed");
        assert_eq!(outcome("/a?b=1"), "/a?b=1&signin=failed");
        assert_eq!(outcome("/a#f=x?y"), "/a?signin=failed#f=x?y");
        assert_eq!(outcome("/a?b#f"), "/a?b&signin=failed#f");
    }
}
