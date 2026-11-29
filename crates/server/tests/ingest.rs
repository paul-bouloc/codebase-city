//! Ingestion of archives served by a local fake GitHub: no network.

// Test helpers are not `#[test]` functions, so clippy.toml does not cover them.
#![allow(clippy::unwrap_used)]

#[path = "support/fake_github.rs"]
mod fake_github;

use std::sync::{Arc, Mutex};
use std::time::Duration;

use analyzer::files::{Language, MAX_DEPTH, SourceFile};
use fake_github::{FakeGithub, Reply, SHA, repo, tarball, tarball_path};
use model::Ignored;
use server::cpu::Meter;
use server::ingest::{IngestError, Ingested, Limits, Progress, ingest, ingest_archive};

async fn serve(reply: Reply, limits: &Limits) -> Result<Ingested, IngestError> {
    let github = FakeGithub::start().await;
    github.on(&tarball_path(), [reply]);
    ingest(
        &github.client(None),
        &repo(),
        SHA,
        limits,
        Arc::new(|_| {}),
        &Meter::default(),
    )
    .await
}

async fn ingest_files(files: &[(&str, &[u8])], limits: &Limits) -> Result<Ingested, IngestError> {
    serve(Reply::Archive(tarball(files)), limits).await
}

fn file<'a>(ingested: &'a Ingested, path: &str) -> &'a SourceFile {
    ingested
        .files
        .iter()
        .find(|file| file.path == path)
        .unwrap_or_else(|| panic!("{path} is missing"))
}

fn paths(ingested: &Ingested) -> Vec<&str> {
    ingested
        .files
        .iter()
        .map(|file| file.path.as_str())
        .collect()
}

#[tokio::test]
async fn files_come_with_their_language_lines_and_content() {
    let index = b"export const a = 1\nexport const b = 2\n";
    let ingested = ingest_files(
        &[
            ("src/index.ts", index),
            ("README.md", b"# Harbor\n\nDocks.\n"),
            ("package.json", b"{\"name\":\"harbor\"}"),
        ],
        &Limits::default(),
    )
    .await
    .unwrap();

    assert_eq!(
        paths(&ingested),
        ["src/index.ts", "README.md", "package.json"]
    );
    let index_file = file(&ingested, "src/index.ts");
    assert_eq!(index_file.language, Language::TypeScript);
    assert_eq!(index_file.lines, 2);
    assert!(!index_file.generated);
    assert_eq!(index_file.content.as_deref(), Some(&index[..]));

    let readme = file(&ingested, "README.md");
    assert_eq!(readme.language, Language::Other("Markdown"));
    assert_eq!(readme.lines, 3);
    assert_eq!(readme.content, None);
    assert!(file(&ingested, "package.json").content.is_some());

    assert_eq!(ingested.kept_bytes, (index.len() + 17) as u64);
    assert!(ingested.archive_bytes > 0);
    assert!(ingested.unpacked_bytes > ingested.archive_bytes);
    assert_eq!(ingested.ignored, Ignored::default());
}

#[tokio::test]
async fn files_too_deep_to_index_are_counted_apart() {
    let at = |depth: usize| format!("{}a.ts", "d/".repeat(depth));
    let deepest = at(MAX_DEPTH);
    let too_deep = at(MAX_DEPTH + 1);
    let far_too_deep = at(3000);
    let github = FakeGithub::start().await;
    github.on(
        &tarball_path(),
        [Reply::Archive(tarball(&[
            (deepest.as_str(), b"export const a = 1\n"),
            (too_deep.as_str(), b"export const b = 2\n"),
            (far_too_deep.as_str(), b"export const c = 3\n"),
        ]))],
    );
    let events = Arc::new(Mutex::new(Vec::new()));
    let recorded = Arc::clone(&events);
    let on_progress = Arc::new(move |progress| recorded.lock().unwrap().push(progress));
    let ingested = ingest(
        &github.client(None),
        &repo(),
        SHA,
        &Limits::default(),
        on_progress,
        &Meter::default(),
    )
    .await
    .unwrap();

    assert_eq!(paths(&ingested), [deepest.as_str()]);
    assert_eq!(
        ingested.ignored,
        Ignored {
            deep: 2,
            ..Ignored::default()
        }
    );
    // The progress counts them among the skipped files.
    let events = events.lock().unwrap();
    let last_reading = events
        .iter()
        .rfind(|event| matches!(event, Progress::Reading { .. }));
    assert_eq!(
        last_reading,
        Some(&Progress::Reading {
            kept: 1,
            skipped: 2
        })
    );
}

#[tokio::test]
async fn skipped_files_are_counted_by_reason() {
    let long_line = "x".repeat(2000);
    let ingested = ingest_files(
        &[
            ("node_modules/left-pad/index.js", b"module.exports = 1\n"),
            ("dist/app.js", b"console.log(1)\n"),
            ("public/vendor.min.js", b"var a=1\n"),
            ("src/bundle.js", long_line.as_bytes()),
            ("assets/logo.png", b"not really a png"),
            ("data/blob.dat", b"head\0tail"),
            ("src/main.js", b"import './bundle.js'\n"),
        ],
        &Limits::default(),
    )
    .await
    .unwrap();

    assert_eq!(paths(&ingested), ["src/main.js"]);
    assert_eq!(
        ingested.ignored,
        Ignored {
            vendored: 2,
            minified: 2,
            binary: 2,
            deep: 0,
        }
    );
}

#[tokio::test]
async fn generated_files_are_kept_and_marked() {
    let go_header = b"// Code generated by stringer. DO NOT EDIT.\n\npackage api\n";
    let ingested = ingest_files(
        &[
            ("api/generated/client.ts", b"export {}\n"),
            ("api/kind_string.go", go_header),
            ("package-lock.json", b"{}\n"),
            ("api/client.ts", b"export {}\n"),
        ],
        &Limits::default(),
    )
    .await
    .unwrap();

    assert!(file(&ingested, "api/generated/client.ts").generated);
    assert!(file(&ingested, "api/kind_string.go").generated);
    assert!(file(&ingested, "package-lock.json").generated);
    assert!(!file(&ingested, "api/client.ts").generated);
    assert!(file(&ingested, "api/kind_string.go").content.is_some());
}

#[tokio::test]
async fn large_files_are_counted_without_their_content() {
    let large = "let a = 1\n".repeat(30);
    let limits = Limits {
        file_bytes: 100,
        ..Limits::default()
    };
    let ingested = ingest_files(&[("src/large.ts", large.as_bytes())], &limits)
        .await
        .unwrap();

    let large_file = file(&ingested, "src/large.ts");
    assert_eq!(large_file.lines, 30);
    assert_eq!(large_file.content, None);
    assert_eq!(ingested.kept_bytes, 0);
}

#[tokio::test]
async fn gitattributes_apply_to_files_read_before_them() {
    let ingested = ingest_files(
        &[
            ("docs/guide.md", b"# Guide\n"),
            ("src/api.pb.ts", b"export {}\n"),
            ("src/schema.generated.ts", b"export {}\n"),
            ("src/index.ts", b"export {}\n"),
            (
                ".gitattributes",
                b"docs/** linguist-vendored\n*.pb.ts linguist-generated\nsrc/schema.generated.ts -linguist-generated\n",
            ),
        ],
        &Limits::default(),
    )
    .await
    .unwrap();

    assert!(!paths(&ingested).contains(&"docs/guide.md"));
    assert_eq!(ingested.ignored.vendored, 1);
    assert!(file(&ingested, "src/api.pb.ts").generated);
    assert!(!file(&ingested, "src/schema.generated.ts").generated);
    assert!(!file(&ingested, "src/index.ts").generated);
    assert_eq!(ingested.kept_bytes, 30);
}

#[tokio::test]
async fn files_vendored_by_rules_read_earlier_do_not_count_against_the_limits() {
    let ingested = ingest_files(
        &[
            (".gitattributes", b"legacy/** linguist-vendored\n"),
            ("legacy/a.js", b"var a = 1\n"),
            ("legacy/b.js", b"var b = 1\n"),
            ("src/index.ts", b"export {}\n"),
        ],
        &Limits {
            kept_files: 1,
            ..Limits::default()
        },
    )
    .await
    .unwrap();

    assert_eq!(paths(&ingested), [".gitattributes", "src/index.ts"]);
    assert_eq!(ingested.ignored.vendored, 2);
}

#[tokio::test]
async fn a_negated_attribute_hands_the_file_back_to_detection() {
    let ingested = ingest_files(
        &[
            (".gitattributes", b"*.ts linguist-generated\n"),
            ("api/.gitattributes", b"*.ts !linguist-generated\n"),
            ("api/user.generated.ts", b"export {}\n"),
            ("api/user.ts", b"export {}\n"),
        ],
        &Limits::default(),
    )
    .await
    .unwrap();

    assert!(file(&ingested, "api/user.generated.ts").generated);
    assert!(!file(&ingested, "api/user.ts").generated);
}

#[tokio::test]
async fn every_limit_stops_the_ingestion() {
    let files: &[(&str, &[u8])] = &[
        ("src/a.ts", b"export const a = 'some content'\n"),
        ("src/b.ts", b"export const b = 'some content'\n"),
        ("src/c.ts", b"export const c = 'some content'\n"),
    ];
    let cases = [
        (
            Limits {
                archive_bytes: 10,
                ..Limits::default()
            },
            IngestError::ArchiveTooLarge { limit: 10 },
        ),
        (
            Limits {
                unpacked_bytes: 1000,
                ..Limits::default()
            },
            IngestError::UnpackedTooLarge { limit: 1000 },
        ),
        (
            Limits {
                kept_bytes: 40,
                ..Limits::default()
            },
            IngestError::KeptTooLarge { limit: 40 },
        ),
        (
            Limits {
                kept_files: 2,
                ..Limits::default()
            },
            IngestError::TooManyFiles { limit: 2 },
        ),
        (
            Limits {
                entries: 3,
                ..Limits::default()
            },
            IngestError::TooManyEntries { limit: 3 },
        ),
    ];
    for (limits, expected) in cases {
        let error = ingest_files(files, &limits).await.unwrap_err();
        assert_eq!(error, expected);
    }
    // The same archive passes with the default limits.
    assert!(ingest_files(files, &Limits::default()).await.is_ok());
}

#[tokio::test]
async fn a_download_that_drags_on_is_stopped() {
    let content: String = (0..2000)
        .map(|i| format!("export const v{i} = {}\n", i * 7919 % 10007))
        .collect();
    let archive = tarball(&[("src/a.ts", content.as_bytes())]);
    // 64-byte chunks, 30 ms apart: far more than the 100 ms allowed.
    assert!(archive.len() > 64 * 20, "{} bytes", archive.len());
    let limits = Limits {
        download: Duration::from_millis(100),
        ..Limits::default()
    };
    let error = serve(
        Reply::SlowArchive(archive, Duration::from_millis(30)),
        &limits,
    )
    .await
    .unwrap_err();
    assert_eq!(
        error,
        IngestError::DownloadTimeout {
            limit: Duration::from_millis(100)
        }
    );
}

#[tokio::test]
async fn a_slow_reader_is_not_a_slow_download() {
    // 500 small files make the reader report its progress, then a file
    // that does not compress, so the archive is still arriving
    let mut seed = 1u32;
    let noise: String = (0..40_000)
        .map(|_| {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            char::from(b'a' + (seed >> 24) as u8 % 26)
        })
        .collect();
    let names: Vec<String> = (0..500).map(|i| format!("src/f{i}.ts")).collect();
    let mut files: Vec<(&str, &[u8])> = names
        .iter()
        .map(|name| (name.as_str(), b"export const a = 1\n".as_slice()))
        .collect();
    files.push(("src/noise.ts", noise.as_bytes()));

    let github = FakeGithub::start().await;
    github.on(
        &tarball_path(),
        [Reply::SlowArchive(tarball(&files), Duration::ZERO)],
    );
    // The reader stalls for 1 s at its first progress report, with the
    // channel full behind it; the network alone takes far less than 500 ms
    let on_progress = Arc::new(|progress| {
        if let Progress::Reading { kept: 500, .. } = progress {
            std::thread::sleep(Duration::from_secs(1));
        }
    });
    let limits = Limits {
        download: Duration::from_millis(500),
        ..Limits::default()
    };
    let ingested = ingest(
        &github.client(None),
        &repo(),
        SHA,
        &limits,
        on_progress,
        &Meter::default(),
    )
    .await
    .unwrap();
    assert_eq!(ingested.files.len(), 501);
}

#[tokio::test]
async fn a_corrupt_archive_is_refused() {
    let error = serve(
        Reply::Archive(b"not a gzip file".to_vec()),
        &Limits::default(),
    )
    .await
    .unwrap_err();
    assert!(matches!(error, IngestError::InvalidArchive(_)), "{error:?}");
}

#[tokio::test]
async fn progress_is_reported() {
    let github = FakeGithub::start().await;
    github.on(
        &tarball_path(),
        [
            Reply::text(429, "rate-limited"),
            Reply::Archive(tarball(&[
                ("src/a.ts", b"export {}\n"),
                ("logo.png", b"png"),
            ])),
        ],
    );
    let events = Arc::new(Mutex::new(Vec::new()));
    let recorded = Arc::clone(&events);
    let on_progress = Arc::new(move |progress| recorded.lock().unwrap().push(progress));

    ingest(
        &github.client(None),
        &repo(),
        SHA,
        &Limits::default(),
        on_progress,
        &Meter::default(),
    )
    .await
    .unwrap();

    let events = events.lock().unwrap();
    assert_eq!(
        events.first(),
        Some(&Progress::WaitingForGithub(Duration::from_millis(10)))
    );
    assert!(
        events
            .iter()
            .any(|event| matches!(event, Progress::Downloading { bytes, .. } if *bytes > 0))
    );
    // The fake GitHub sends the archive whole, with its length.
    let downloaded = events
        .iter()
        .rfind(|event| matches!(event, Progress::Downloading { .. }));
    assert!(
        matches!(downloaded, Some(&Progress::Downloading { bytes, total }) if total == Some(bytes)),
        "{downloaded:?}"
    );
    // Told once, after the last byte.
    let ends: Vec<usize> = events
        .iter()
        .enumerate()
        .filter(|(_, event)| matches!(event, Progress::Downloaded))
        .map(|(index, _)| index)
        .collect();
    let last_bytes = events
        .iter()
        .rposition(|event| matches!(event, Progress::Downloading { .. }));
    assert_eq!(ends.len(), 1, "{events:?}");
    assert!(last_bytes.is_some_and(|last| last < ends[0]), "{events:?}");
    // Download and reading run side by side: only their own order is fixed.
    let last_reading = events
        .iter()
        .rfind(|event| matches!(event, Progress::Reading { .. }));
    assert_eq!(
        last_reading,
        Some(&Progress::Reading {
            kept: 1,
            skipped: 1
        })
    );
}

#[test]
fn a_local_archive_is_read_like_a_download() {
    let archive = tarball(&[("src/main.ts", b"export const a = 1\n")]);
    let bytes = archive.len() as u64;
    let ingested = ingest_archive(archive.as_slice(), bytes, &Limits::default(), &|_| {}).unwrap();
    assert_eq!(paths(&ingested), ["src/main.ts"]);
    assert_eq!(ingested.archive_bytes, bytes);

    let limits = Limits {
        archive_bytes: bytes - 1,
        ..Limits::default()
    };
    let refused = ingest_archive(archive.as_slice(), bytes, &limits, &|_| {});
    assert!(matches!(refused, Err(IngestError::ArchiveTooLarge { .. })));
}
