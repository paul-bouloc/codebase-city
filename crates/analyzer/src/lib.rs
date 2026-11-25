//! Pure analysis core: turns in-memory files into an analysis result, without any I/O.

#![forbid(unsafe_code)]

mod analyze;
pub mod files;
pub mod graph;
mod islands;
pub mod lang;
pub mod layout;
mod packages;
mod progress;
mod resolve;
pub mod tour;

pub use analyze::{ANALYZER_VERSION, Report, analyze, analyze_with_progress, analyze_with_report};
pub use graph::edges::ImportReport;
pub use graph::roles::RolesReport;
pub use progress::{OnStep, Step};

/// Counts and indexes are `u32` in the result: far more than ingestion keeps.
fn saturating_u32(value: usize) -> u32 {
    u32::try_from(value).unwrap_or(u32::MAX)
}
