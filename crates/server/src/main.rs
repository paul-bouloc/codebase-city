use std::future::IntoFuture;
use std::net::SocketAddr;
use std::pin::pin;
use std::process::ExitCode;
use std::sync::Arc;
use std::time::Duration;

use anyhow::Context;
use server::auth::Auth;
use server::auth::oauth::{OauthClient, OauthEndpoints};
use server::config::Config;
use server::github::{Descriptions, GithubClient};
use server::http::limits::Limits;
use server::http::{self, AppState};
use server::queue::{self, Queue, QueueConfig};
use server::{store, telemetry};
use tokio::net::TcpListener;
use tokio::sync::watch;

/// How long the end waits for analyses still computing. Their analyses are
/// queued again by then, so another start runs them.
const COMPUTATIONS_GRACE: Duration = Duration::from_secs(5);
/// How often analyses past their days in a history are forgotten.
const FORGET_EVERY: Duration = Duration::from_secs(60 * 60);

fn main() -> ExitCode {
    let config = match Config::from_env() {
        Ok(config) => config,
        Err(error) => {
            // Logging is not set up yet: its format is part of the config.
            eprintln!("configuration error: {error}");
            return ExitCode::FAILURE;
        }
    };
    telemetry::init(config.log_format);

    let runtime = match tokio::runtime::Runtime::new() {
        Ok(runtime) => runtime,
        Err(error) => {
            tracing::error!(%error, "could not start the async runtime");
            return ExitCode::FAILURE;
        }
    };
    let outcome = runtime.block_on(run(config));
    // A computation cannot be stopped, and dropping the runtime would wait
    // for it to end.
    runtime.shutdown_timeout(COMPUTATIONS_GRACE);

    match outcome {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            tracing::error!("{error:#}");
            ExitCode::FAILURE
        }
    }
}

async fn run(config: Config) -> anyhow::Result<()> {
    let pool = store::connect(&config.database_url)
        .await
        .context("could not connect to the database or apply migrations")?;

    if !config.web_dir.join("index.html").is_file() {
        tracing::warn!(
            web_dir = %config.web_dir.display(),
            "web app not found: build it with `pnpm run build` in web/"
        );
    }

    let github = GithubClient::new(config.github_token.clone())
        .context("could not set up the GitHub client")?;
    let workers = queue::parallel_setting(&pool)
        .await
        .context("could not read how many analyses to run at once")?;
    let descriptions = Descriptions::new(github.clone());
    let queue = Queue::new(
        pool.clone(),
        github,
        QueueConfig {
            workers,
            ..QueueConfig::default()
        },
    );

    let github_app = match config.github_app.clone() {
        Some(app) => Some(
            OauthClient::new(app, OauthEndpoints::default())
                .context("could not set up signing in with GitHub")?,
        ),
        None => {
            tracing::warn!(
                "GITHUB_APP_CLIENT_ID and GITHUB_APP_CLIENT_SECRET are not set: nobody can sign in"
            );
            None
        }
    };
    if config.admin_github_ids.is_empty() {
        tracing::info!("ADMIN_GITHUB_IDS is not set: nobody can open the admin");
    }
    let auth = Arc::new(
        Auth::new(config.public_origin.clone(), github_app)
            .with_admins(config.admin_github_ids.clone()),
    );
    let app = http::router(
        AppState {
            pool: pool.clone(),
            auth,
            queue: queue.clone(),
            descriptions,
            limits: Limits::new(config.client_ip.clone()),
        },
        &config.web_dir,
    );
    let listener = TcpListener::bind(config.addr)
        .await
        .with_context(|| format!("could not listen on {}", config.addr))?;
    tracing::info!(addr = %config.addr, version = env!("CARGO_PKG_VERSION"), "server started");
    // Once nothing can fail before serving, so a failed start leaves no
    // analysis behind.
    let analyses = queue.start();
    // Stopped before the pool closes; an interrupted update leaves nothing
    // half done.
    let forgetting = tokio::spawn(store::history::keep_forgetting(pool.clone(), FORGET_EVERY));

    // One signal stops both at once: connections drain while the analyses
    // under way are queued again.
    let (signal, signalled) = watch::channel(false);
    tokio::spawn(async move {
        shutdown_signal().await;
        signal.send_replace(true);
    });
    let mut on_signal = signalled.clone();
    let served = axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(async move { until_true(&mut on_signal).await })
    .into_future();
    let mut served = pin!(served);
    let mut signalled = signalled;
    let served = tokio::select! {
        served = &mut served => {
            analyses.stop().await;
            served
        }
        () = until_true(&mut signalled) => tokio::join!(served, analyses.stop()).0,
    };
    forgetting.abort();
    served.context("server error")?;
    pool.close().await;
    tracing::info!("server stopped");
    Ok(())
}

async fn until_true(flag: &mut watch::Receiver<bool>) {
    // Drops the borrow it returns.
    let _ = flag.wait_for(|&set| set).await;
}

/// Resolves on Ctrl+C or SIGTERM (what Docker and Railway send on stop).
async fn shutdown_signal() {
    let ctrl_c = async {
        if let Err(error) = tokio::signal::ctrl_c().await {
            tracing::error!(%error, "could not listen for Ctrl+C");
            std::future::pending::<()>().await;
        }
    };

    #[cfg(unix)]
    let terminate = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut signal) => {
                signal.recv().await;
            }
            Err(error) => {
                tracing::error!(%error, "could not listen for SIGTERM");
                std::future::pending::<()>().await;
            }
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        () = ctrl_c => {}
        () = terminate => {}
    }
    tracing::info!("shutdown signal received, draining connections");
}
