//! Stored results, against a real Postgres (`just db-up`): each test gets a
//! fresh database with the migrations applied.

#![allow(clippy::unwrap_used)]

use model::{AnalysisResult, FORMAT_VERSION};
use server::github::RepoName;
use server::preview::Summary;
use server::store::results::{
    Dates, Shown, Stored, body, decompress, encode, exists, find, latest, latest_shown, preview_at,
    purge_commit, purge_repo, save, shown_at, store_preview, usage,
};
use sqlx::PgPool;

const CURRENT: &str = analyzer::ANALYZER_VERSION;

fn sha(n: u8) -> String {
    format!("{n:02x}").repeat(20)
}

fn result(owner: &str, sha: &str, analyzer_version: &str) -> AnalysisResult {
    let mut result: AnalysisResult = serde_json::from_str(include_str!(
        "../../../web/src/data/generated/sample-result.json"
    ))
    .unwrap();
    result.repo.owner = owner.to_owned();
    result.repo.name = "harbor".to_owned();
    result.sha = sha.to_owned();
    result.analyzer_version = analyzer_version.to_owned();
    result
}

async fn store(pool: &PgPool, owner: &str, sha: &str, analyzer_version: &str) -> u64 {
    save(
        pool,
        &encode(&result(owner, sha, analyzer_version)).unwrap(),
        Dates::default(),
    )
    .await
    .unwrap()
}

/// Stores a result of acme/harbor asked for at `requested_at`, of a commit
/// made at `committed_at`.
async fn store_dated(
    pool: &PgPool,
    sha: &str,
    analyzer_version: &str,
    requested_at: &str,
    committed_at: &str,
) -> u64 {
    let dates = Dates {
        committed_at: Some(committed_at),
        requested_at: Some(requested_at),
    };
    save(
        pool,
        &encode(&result("acme", sha, analyzer_version)).unwrap(),
        dates,
    )
    .await
    .unwrap()
}

async fn committed_at(pool: &PgPool, sha: &str) -> String {
    sqlx::query_scalar(
        "SELECT to_char(committed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"')
         FROM results WHERE sha = $1",
    )
    .bind(sha)
    .fetch_one(pool)
    .await
    .unwrap()
}

fn harbor() -> RepoName {
    RepoName::parse("acme/harbor").unwrap()
}

/// The commit and analyzer version of every stored result, latest first.
async fn shas(pool: &PgPool) -> Vec<(String, String)> {
    sqlx::query_as("SELECT sha, analyzer_version FROM results ORDER BY created_at DESC, id DESC")
        .fetch_all(pool)
        .await
        .unwrap()
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_stored_result_reads_back_unchanged(pool: PgPool) {
    let original = result("acme", &sha(1), CURRENT);
    save(&pool, &encode(&original).unwrap(), Dates::default())
        .await
        .unwrap();

    let stored = find(&pool, &harbor(), &sha(1)).await.unwrap().unwrap();
    assert_eq!(stored.sha, sha(1));
    assert_eq!(stored.analyzer_version, CURRENT);
    let decoded: AnalysisResult =
        serde_json::from_slice(&decompress(&stored.body).unwrap()).unwrap();
    assert_eq!(decoded, original);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn find_wants_the_same_commit_and_analyzer_version(pool: PgPool) {
    store(&pool, "acme", &sha(1), "0.0.1").await;
    store(&pool, "acme", &sha(2), CURRENT).await;

    assert_eq!(find(&pool, &harbor(), &sha(1)).await.unwrap(), None);
    assert_eq!(find(&pool, &harbor(), &sha(3)).await.unwrap(), None);
    let other = RepoName::parse("acme/other").unwrap();
    assert_eq!(find(&pool, &other, &sha(2)).await.unwrap(), None);
    assert!(find(&pool, &harbor(), &sha(2)).await.unwrap().is_some());

    assert!(!exists(&pool, &harbor(), &sha(1)).await.unwrap());
    assert!(!exists(&pool, &other, &sha(2)).await.unwrap());
    assert!(
        exists(&pool, &RepoName::parse("ACME/Harbor").unwrap(), &sha(2))
            .await
            .unwrap()
    );
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn names_are_matched_whatever_their_case(pool: PgPool) {
    store(&pool, "Acme", &sha(1), CURRENT).await;
    let shouted = RepoName::parse("ACME/Harbor").unwrap();
    assert!(find(&pool, &shouted, &sha(1)).await.unwrap().is_some());
    assert!(latest(&pool, &shouted).await.unwrap().is_some());

    // One repository, named as GitHub last spelled it.
    store(&pool, "acme", &sha(2), CURRENT).await;
    let repos: Vec<(String,)> = sqlx::query_as("SELECT owner FROM repos")
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(repos, [("acme".to_owned(),)]);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn storing_the_same_key_again_replaces_it(pool: PgPool) {
    store(&pool, "acme", &sha(1), CURRENT).await;
    store(&pool, "acme", &sha(2), CURRENT).await;
    store(&pool, "acme", &sha(1), CURRENT).await;

    assert_eq!(
        shas(&pool).await,
        [(sha(1), CURRENT.to_owned()), (sha(2), CURRENT.to_owned())]
    );
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn latest_serves_an_older_analyzer_version_of_the_same_format(pool: PgPool) {
    assert_eq!(latest(&pool, &harbor()).await.unwrap(), None);
    store(&pool, "acme", &sha(1), CURRENT).await;
    store(&pool, "acme", &sha(2), "0.0.1").await;

    let Stored {
        sha: latest_sha,
        analyzer_version,
        ..
    } = latest(&pool, &harbor()).await.unwrap().unwrap();
    assert_eq!((latest_sha, analyzer_version.as_str()), (sha(2), "0.0.1"));
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_result_of_another_format_is_never_served_and_goes_at_the_next_save(pool: PgPool) {
    store(&pool, "acme", &sha(1), CURRENT).await;
    sqlx::query("UPDATE results SET format_version = $1")
        .bind(i32::try_from(FORMAT_VERSION).unwrap() - 1)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(find(&pool, &harbor(), &sha(1)).await.unwrap(), None);
    assert_eq!(latest(&pool, &harbor()).await.unwrap(), None);

    assert_eq!(store(&pool, "acme", &sha(2), CURRENT).await, 1);
    assert_eq!(shas(&pool).await, [(sha(2), CURRENT.to_owned())]);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn the_latest_three_commits_are_kept(pool: PgPool) {
    for n in 1..=3 {
        assert_eq!(store(&pool, "acme", &sha(n), CURRENT).await, 0);
    }
    // Another repository is left alone.
    store(&pool, "other", &sha(9), CURRENT).await;

    assert_eq!(store(&pool, "acme", &sha(4), CURRENT).await, 1);
    let kept: Vec<String> = shas(&pool).await.into_iter().map(|(sha, _)| sha).collect();
    assert_eq!(kept, [sha(4), sha(9), sha(3), sha(2)]);
}

/// The audit lines the system wrote: target, before, after, detail.
async fn system_lines(pool: &PgPool) -> Vec<(String, String, String, String)> {
    sqlx::query_as(
        "SELECT target, before, after, detail FROM audit_log
         WHERE actor_id IS NULL AND action = 'old_commit_removed' ORDER BY id",
    )
    .fetch_all(pool)
    .await
    .unwrap()
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_commit_removed_past_the_limit_is_logged(pool: PgPool) {
    for n in 1..=3 {
        store(&pool, "acme", &sha(n), CURRENT).await;
    }
    assert_eq!(system_lines(&pool).await, []);

    store(&pool, "acme", &sha(4), CURRENT).await;
    assert_eq!(
        system_lines(&pool).await,
        [(
            "acme/harbor · 0101010".to_owned(),
            "Stored".to_owned(),
            "deleted".to_owned(),
            "limit 3".to_owned(),
        )]
    );
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_result_replaced_by_a_newer_analyzer_is_not_logged(pool: PgPool) {
    store(&pool, "acme", &sha(1), "0.0.1").await;
    store(&pool, "acme", &sha(1), CURRENT).await;
    assert_eq!(system_lines(&pool).await, []);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_commit_removed_for_its_format_says_so(pool: PgPool) {
    store(&pool, "acme", &sha(1), CURRENT).await;
    sqlx::query("UPDATE results SET format_version = $1")
        .bind(i32::try_from(FORMAT_VERSION).unwrap() - 1)
        .execute(&pool)
        .await
        .unwrap();
    store(&pool, "acme", &sha(2), CURRENT).await;
    let lines = system_lines(&pool).await;
    assert_eq!(lines.len(), 1);
    assert_eq!(lines[0].3, "older result format");
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_commit_keeps_only_its_latest_analysis(pool: PgPool) {
    store(&pool, "acme", &sha(1), "0.0.1").await;
    store(&pool, "acme", &sha(2), CURRENT).await;

    assert_eq!(store(&pool, "acme", &sha(1), CURRENT).await, 1);
    assert_eq!(
        shas(&pool).await,
        [(sha(1), CURRENT.to_owned()), (sha(2), CURRENT.to_owned())]
    );
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn an_older_analyzer_written_last_does_not_replace_a_newer_one(pool: PgPool) {
    // As during a deployment: the old instance finishes after the new one.
    store(&pool, "acme", &sha(1), "0.10.0").await;
    assert_eq!(store(&pool, "acme", &sha(1), "0.9.0").await, 1);

    assert_eq!(shas(&pool).await, [(sha(1), "0.10.0".to_owned())]);
    let Stored {
        analyzer_version, ..
    } = latest(&pool, &harbor()).await.unwrap().unwrap();
    assert_eq!(analyzer_version, "0.10.0");
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn the_city_asked_for_last_is_the_latest_whatever_its_commit_date(pool: PgPool) {
    store_dated(
        &pool,
        &sha(2),
        CURRENT,
        "2026-11-20T10:00:00Z",
        "2026-11-20T09:00:00Z",
    )
    .await;
    // The branch was force-pushed back to an older commit, then asked for.
    let removed = store_dated(
        &pool,
        &sha(1),
        CURRENT,
        "2026-11-21T10:00:00Z",
        "2026-11-01T09:00:00Z",
    )
    .await;

    assert_eq!(removed, 0);
    let Stored {
        sha: latest_sha, ..
    } = latest(&pool, &harbor()).await.unwrap().unwrap();
    assert_eq!(latest_sha, sha(1));
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_late_analysis_of_an_older_request_is_not_the_latest(pool: PgPool) {
    store_dated(
        &pool,
        &sha(2),
        CURRENT,
        "2026-11-20T10:00:00Z",
        "2026-11-20T09:00:00Z",
    )
    .await;
    // Asked for before, finished after.
    store_dated(
        &pool,
        &sha(1),
        CURRENT,
        "2026-11-10T10:00:00Z",
        "2026-11-10T09:00:00Z",
    )
    .await;

    let Stored {
        sha: latest_sha, ..
    } = latest(&pool, &harbor()).await.unwrap().unwrap();
    assert_eq!(latest_sha, sha(2));
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn the_retention_never_removes_the_commit_it_stores(pool: PgPool) {
    for (n, day) in [(1, "02"), (2, "03"), (3, "04")] {
        let at = format!("2026-11-{day}T10:00:00Z");
        store_dated(&pool, &sha(n), CURRENT, &at, &at).await;
    }
    // Asked for before the three, finished after them.
    let removed = store_dated(
        &pool,
        &sha(4),
        CURRENT,
        "2026-11-01T10:00:00Z",
        "2026-11-01T10:00:00Z",
    )
    .await;

    assert_eq!(removed, 1);
    let mut kept: Vec<String> = shas(&pool).await.into_iter().map(|(sha, _)| sha).collect();
    kept.sort();
    assert_eq!(kept, [sha(2), sha(3), sha(4)]);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn an_unknown_commit_date_never_replaces_a_known_one(pool: PgPool) {
    store_dated(
        &pool,
        &sha(1),
        CURRENT,
        "2026-11-20T10:00:00Z",
        "2026-11-01T09:00:00Z",
    )
    .await;
    store(&pool, "acme", &sha(1), CURRENT).await;
    assert_eq!(committed_at(&pool, &sha(1)).await, "2026-11-01T09:00:00Z");
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_newer_analyzer_counts_as_this_one(pool: PgPool) {
    // As after rolling back to an older analyzer.
    store(&pool, "acme", &sha(1), "999.0.0").await;
    store(&pool, "acme", &sha(2), "0.0.1").await;

    assert!(exists(&pool, &harbor(), &sha(1)).await.unwrap());
    let found = find(&pool, &harbor(), &sha(1)).await.unwrap().unwrap();
    assert_eq!(found.analyzer_version, "999.0.0");
    assert!(!exists(&pool, &harbor(), &sha(2)).await.unwrap());
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn an_analyzer_version_must_read_as_numbers(pool: PgPool) {
    let encoded = encode(&result("acme", &sha(1), "0.20.0-dev")).unwrap();
    assert!(save(&pool, &encoded, Dates::default()).await.is_err());
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn the_number_of_commits_kept_is_a_setting(pool: PgPool) {
    sqlx::query("UPDATE settings SET value = '1' WHERE key = 'results_kept_per_repo'")
        .execute(&pool)
        .await
        .unwrap();
    store(&pool, "acme", &sha(1), CURRENT).await;
    assert_eq!(store(&pool, "acme", &sha(2), CURRENT).await, 1);
    assert_eq!(shas(&pool).await, [(sha(2), CURRENT.to_owned())]);

    // Zero would remove what was just stored: one is the floor.
    sqlx::query("UPDATE settings SET value = '0' WHERE key = 'results_kept_per_repo'")
        .execute(&pool)
        .await
        .unwrap();
    store(&pool, "acme", &sha(3), CURRENT).await;
    assert_eq!(shas(&pool).await, [(sha(3), CURRENT.to_owned())]);

    // A fraction is rounded down.
    sqlx::query("UPDATE settings SET value = '2.7' WHERE key = 'results_kept_per_repo'")
        .execute(&pool)
        .await
        .unwrap();
    for n in 4..=5 {
        store(&pool, "acme", &sha(n), CURRENT).await;
    }
    assert_eq!(shas(&pool).await.len(), 2);
}

/// Stores five commits and returns how many are kept.
async fn kept_after_five(pool: &PgPool) -> usize {
    for n in 1..=5 {
        store(pool, "acme", &sha(n), CURRENT).await;
    }
    shas(pool).await.len()
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_missing_setting_keeps_three_commits(pool: PgPool) {
    sqlx::query("DELETE FROM settings")
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(kept_after_five(&pool).await, 3);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_setting_that_is_not_a_number_keeps_three_commits(pool: PgPool) {
    for value in [r#""three""#, r#""2""#, "null", "true", "[1]"] {
        sqlx::query("UPDATE settings SET value = $1::jsonb WHERE key = 'results_kept_per_repo'")
            .bind(value)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("DELETE FROM results")
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(kept_after_five(&pool).await, 3, "{value}");
    }
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn at_most_ten_commits_are_kept_as_the_admin_allows(pool: PgPool) {
    sqlx::query("UPDATE settings SET value = '50' WHERE key = 'results_kept_per_repo'")
        .execute(&pool)
        .await
        .unwrap();
    for n in 1..=12 {
        store(&pool, "acme", &sha(n), CURRENT).await;
    }
    assert_eq!(shas(&pool).await.len(), 10);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_huge_setting_does_not_fail_the_save(pool: PgPool) {
    sqlx::query("UPDATE settings SET value = '1e30' WHERE key = 'results_kept_per_repo'")
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(kept_after_five(&pool).await, 5);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_commit_can_be_purged(pool: PgPool) {
    store(&pool, "acme", &sha(1), "0.0.1").await;
    store(&pool, "acme", &sha(2), CURRENT).await;
    store(&pool, "other", &sha(1), CURRENT).await;

    assert_eq!(purge_commit(&pool, &harbor(), &sha(1)).await.unwrap(), 1);
    assert_eq!(purge_commit(&pool, &harbor(), &sha(1)).await.unwrap(), 0);
    assert_eq!(
        shas(&pool).await,
        [(sha(1), CURRENT.to_owned()), (sha(2), CURRENT.to_owned())]
    );
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_repository_can_be_purged(pool: PgPool) {
    store(&pool, "acme", &sha(1), CURRENT).await;
    store(&pool, "acme", &sha(2), CURRENT).await;
    store(&pool, "other", &sha(3), CURRENT).await;

    assert!(purge_repo(&pool, &harbor()).await.unwrap());
    assert!(!purge_repo(&pool, &harbor()).await.unwrap());
    assert_eq!(shas(&pool).await, [(sha(3), CURRENT.to_owned())]);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn usage_counts_results_and_bytes(pool: PgPool) {
    let empty = usage(&pool).await.unwrap();
    assert_eq!((empty.results, empty.stored_bytes), (0, 0));
    assert!(empty.database_bytes > 0);

    let mut bytes = 0;
    for owner in ["acme", "other"] {
        let encoded = encode(&result(owner, &sha(1), CURRENT)).unwrap();
        save(&pool, &encoded, Dates::default()).await.unwrap();
        bytes += encoded.stored_size() as i64;
    }
    let used = usage(&pool).await.unwrap();
    assert_eq!(used.results, 2);
    assert_eq!(used.stored_bytes, bytes);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn concurrent_saves_to_one_repository_keep_the_retention(pool: PgPool) {
    sqlx::query("UPDATE settings SET value = '2' WHERE key = 'results_kept_per_repo'")
        .execute(&pool)
        .await
        .unwrap();
    let saves: Vec<_> = (1..=16)
        .map(|n| {
            let pool = pool.clone();
            tokio::spawn(async move { store(&pool, "acme", &sha(n), CURRENT).await })
        })
        .collect();
    for save in saves {
        save.await.unwrap();
    }
    assert_eq!(shas(&pool).await.len(), 2);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn the_body_is_not_compressed_twice(pool: PgPool) {
    let storage: i8 = sqlx::query_scalar(
        "SELECT attstorage FROM pg_attribute WHERE attrelid = 'results'::regclass AND attname = 'body'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(storage as u8, b'e');
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_result_is_stored_with_its_numbers_and_its_preview(pool: PgPool) {
    let original = result("acme", &sha(1), CURRENT);
    let encoded = encode(&original)
        .unwrap()
        .with_preview(Some(b"png".to_vec()));
    save(&pool, &encoded, Dates::default()).await.unwrap();

    let summary = Summary::of(&original);
    let shown = Shown {
        repo: harbor(),
        sha: sha(1),
        summary: Some(summary),
    };
    assert_eq!(
        latest_shown(&pool, &harbor()).await.unwrap(),
        Some(shown.clone())
    );
    assert_eq!(
        shown_at(&pool, &harbor(), &sha(1).to_uppercase())
            .await
            .unwrap(),
        Some(shown)
    );
    let preview = preview_at(&pool, &harbor(), &sha(1))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(preview.analyzer_version, CURRENT);
    assert_eq!(preview.preview.as_deref(), Some(b"png".as_slice()));
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn the_page_of_a_city_follows_the_latest_and_the_commit(pool: PgPool) {
    store_dated(
        &pool,
        &sha(1),
        CURRENT,
        "2026-11-01T00:00:00Z",
        "2026-11-01T00:00:00Z",
    )
    .await;
    store_dated(
        &pool,
        &sha(2),
        CURRENT,
        "2026-11-02T00:00:00Z",
        "2026-11-02T00:00:00Z",
    )
    .await;
    let latest = latest_shown(&pool, &harbor()).await.unwrap().unwrap();
    assert_eq!(latest.sha, sha(2));
    let older = shown_at(&pool, &harbor(), &sha(1)).await.unwrap().unwrap();
    assert_eq!(older.sha, sha(1));
    assert_eq!(shown_at(&pool, &harbor(), &sha(3)).await.unwrap(), None);
    let other = RepoName::parse("acme/other").unwrap();
    assert_eq!(latest_shown(&pool, &other).await.unwrap(), None);
}

#[sqlx::test(migrator = "server::store::MIGRATOR")]
async fn a_preview_drawn_late_is_stored_with_the_numbers(pool: PgPool) {
    store(&pool, "acme", &sha(1), CURRENT).await;
    // Stored before previews existed: neither preview nor numbers.
    sqlx::query("UPDATE results SET file_count = NULL, island_count = NULL, layer_count = NULL")
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(
        latest_shown(&pool, &harbor())
            .await
            .unwrap()
            .unwrap()
            .summary,
        None
    );
    let missing = preview_at(&pool, &harbor(), &sha(1))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(missing.preview, None);

    let stored_body = body(&pool, missing.id).await.unwrap().unwrap();
    let decoded: AnalysisResult =
        serde_json::from_slice(&decompress(&stored_body).unwrap()).unwrap();
    let summary = Summary::of(&decoded);
    assert!(
        store_preview(&pool, missing.id, b"png", summary)
            .await
            .unwrap()
    );

    let drawn = preview_at(&pool, &harbor(), &sha(1))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(drawn.preview.as_deref(), Some(b"png".as_slice()));
    assert_eq!(
        latest_shown(&pool, &harbor())
            .await
            .unwrap()
            .unwrap()
            .summary,
        Some(summary)
    );
    // One stored already is kept.
    assert!(
        !store_preview(&pool, missing.id, b"other", summary)
            .await
            .unwrap()
    );
    let kept = preview_at(&pool, &harbor(), &sha(1))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(kept.preview.as_deref(), Some(b"png".as_slice()));
    // Gone in between: nothing to store.
    purge_repo(&pool, &harbor()).await.unwrap();
    assert!(
        !store_preview(&pool, missing.id, b"png", summary)
            .await
            .unwrap()
    );
}
