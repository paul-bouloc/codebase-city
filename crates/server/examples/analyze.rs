//! Builds the city of a GitHub repository through the analysis queue, in
//! the database of `DATABASE_URL`, as the server does, and prints how it
//! goes. Two runs at once on the same repository share one analysis.
//! Ctrl+C queues a running analysis again.

use std::time::{Duration, Instant, SystemTime};

use anyhow::Context;
use server::github::{GithubClient, RepoName, Token};
use server::queue::{self, Analysis, Live, Queue, QueueConfig, Stage, State, Step, Submitted};
use server::store;

const MB: u64 = 1024 * 1024;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let mut args = std::env::args().skip(1);
    let (Some(name), None) = (args.next(), args.next()) else {
        anyhow::bail!("usage: analyze owner/repo");
    };
    let repo = RepoName::parse(&name)?;
    let url = std::env::var("DATABASE_URL").context("analyze needs DATABASE_URL")?;
    // The queue's own tables: this runs the server's queue.
    let pool = store::connect(&url).await?;
    let token = std::env::var("GITHUB_TOKEN")
        .ok()
        .filter(|token| !token.is_empty())
        .map(Token::new);
    let workers = queue::parallel_setting(&pool).await?;
    let queue = Queue::new(
        pool,
        GithubClient::new(token)?,
        QueueConfig {
            workers,
            ..QueueConfig::default()
        },
    );
    let running = queue.start();

    let followed = tokio::select! {
        followed = follow(&queue, &repo) => followed,
        _ = tokio::signal::ctrl_c() => {
            println!("stopping");
            Ok(())
        }
    };
    running.stop().await;
    followed
}

async fn follow(queue: &Queue, repo: &RepoName) -> anyhow::Result<()> {
    let started = Instant::now();
    let (snapshot, submitted) = queue.submit(repo).await?;
    println!(
        "{} @ {} (committed {})",
        snapshot.repo, snapshot.sha, snapshot.committed_at
    );
    let id = match submitted {
        Submitted::Ready => {
            println!("already built by analyzer {}", analyzer::ANALYZER_VERSION);
            return Ok(());
        }
        Submitted::Queued(id) => {
            println!("queued as analysis {}", id.0);
            id
        }
        Submitted::Joined(id) => {
            println!("joined analysis {}, already under way", id.0);
            id
        }
    };

    let mut last = String::new();
    loop {
        let analysis = queue.get(id).await?.context("the analysis vanished")?;
        let position = queue.position(id).await?;
        let live = queue.watch(id).map(|live| *live.borrow());
        let line = describe(&analysis, position, live);
        if line != last {
            println!("{:>7.1} s  {line}", started.elapsed().as_secs_f64());
            last = line;
        }
        match analysis.state {
            State::Failed => anyhow::bail!("the analysis failed"),
            state if state.is_over() => return Ok(()),
            _ => tokio::time::sleep(Duration::from_millis(250)).await,
        }
    }
}

fn describe(analysis: &Analysis, position: Option<u64>, live: Option<Live>) -> String {
    match analysis.state {
        State::Queued => match position {
            Some(rank) => format!("queued, {rank} in line"),
            None => "queued".to_owned(),
        },
        State::Building => {
            let Some(live) = live else {
                // Run by another process: only the database is shared.
                let stage = analysis.stage.map_or("building", stage_name);
                return format!("{stage} (run by another process)");
            };
            if let Some(resumes_at) = live.github_resumes_at {
                let wait = resumes_at
                    .duration_since(SystemTime::now())
                    .unwrap_or_default();
                return format!("waiting {} s for GitHub", wait.as_secs());
            }
            match live.step {
                Some(Step::Downloading) => format!(
                    "downloading, {} MB, {} files kept, {} skipped",
                    live.downloaded_bytes / MB,
                    live.kept_files,
                    live.skipped_files
                ),
                Some(Step::Parsing) => format!(
                    "parsing, {} / {} files",
                    live.parsed_files,
                    live.files_to_parse.unwrap_or_default()
                ),
                Some(Step::Resolving) => format!(
                    "resolving, {} / {} imports",
                    live.resolved_imports,
                    live.imports_to_resolve.unwrap_or_default()
                ),
                Some(Step::Mapping) => match live.islands {
                    Some(islands) => format!("mapped, {islands} islands"),
                    None => "mapping the architecture".to_owned(),
                },
                Some(step) => step.code().to_owned(),
                None => live.stage.map_or("building", stage_name).to_owned(),
            }
        }
        State::Done => format!("done, analyzer {}", analysis.analyzer_version),
        State::Failed => format!(
            "failed: {}",
            analysis.failure.map_or("unknown", |failure| failure.code())
        ),
        State::Cancelled => "cancelled".to_owned(),
    }
}

fn stage_name(stage: Stage) -> &'static str {
    match stage {
        Stage::Downloading => "downloading",
        Stage::Analyzing => "analyzing",
        Stage::Storing => "storing",
    }
}
