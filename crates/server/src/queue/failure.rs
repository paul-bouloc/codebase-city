//! Why an analysis failed, as a stable code the web app turns into words.

use crate::github::GithubError;
use crate::ingest::{IngestError, Limits};
use crate::store::results::StoreError;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Failure {
    /// The repository went missing or private after it was queued.
    NotFound,
    /// Its default branch has no commit.
    Empty,
    /// GitHub did not answer, limited us for too long, or answered
    /// something unreadable.
    GithubUnavailable,
    ArchiveTooLarge,
    UnpackedTooLarge,
    KeptTooLarge,
    TooManyFiles,
    TooManyEntries,
    /// GitHub answered, but the archive did not arrive in time.
    DownloadTimeout,
    AnalysisTimeout,
    InvalidArchive,
    /// The result is above what the database takes.
    ResultTooLarge,
    /// The analysis stopped answering too many times.
    Interrupted,
    Internal,
}

const ALL: [Failure; 14] = [
    Failure::NotFound,
    Failure::Empty,
    Failure::GithubUnavailable,
    Failure::ArchiveTooLarge,
    Failure::UnpackedTooLarge,
    Failure::KeptTooLarge,
    Failure::TooManyFiles,
    Failure::TooManyEntries,
    Failure::DownloadTimeout,
    Failure::AnalysisTimeout,
    Failure::InvalidArchive,
    Failure::ResultTooLarge,
    Failure::Interrupted,
    Failure::Internal,
];

impl Failure {
    pub fn code(self) -> &'static str {
        match self {
            Self::NotFound => "not_found",
            Self::Empty => "empty",
            Self::GithubUnavailable => "github_unavailable",
            Self::ArchiveTooLarge => "archive_too_large",
            Self::UnpackedTooLarge => "unpacked_too_large",
            Self::KeptTooLarge => "kept_too_large",
            Self::TooManyFiles => "too_many_files",
            Self::TooManyEntries => "too_many_entries",
            Self::DownloadTimeout => "download_timeout",
            Self::AnalysisTimeout => "analysis_timeout",
            Self::InvalidArchive => "invalid_archive",
            Self::ResultTooLarge => "result_too_large",
            Self::Interrupted => "interrupted",
            Self::Internal => "internal",
        }
    }

    /// The limit in force that this failure went over, for its message:
    /// bytes or a count. None for a failure that is no limit.
    pub fn limit(self, limits: &Limits) -> Option<u64> {
        match self {
            Self::ArchiveTooLarge => Some(limits.archive_bytes),
            Self::UnpackedTooLarge => Some(limits.unpacked_bytes),
            Self::KeptTooLarge => Some(limits.kept_bytes),
            Self::TooManyFiles => Some(u64::from(limits.kept_files)),
            Self::TooManyEntries => Some(u64::from(limits.entries)),
            _ => None,
        }
    }

    /// The failure a stored code stands for. A code this version does not
    /// know reads as an internal error.
    pub fn from_code(code: &str) -> Self {
        ALL.into_iter()
            .find(|failure| failure.code() == code)
            .unwrap_or(Self::Internal)
    }
}

impl From<&GithubError> for Failure {
    fn from(error: &GithubError) -> Self {
        match error {
            GithubError::NotFound => Self::NotFound,
            GithubError::Empty => Self::Empty,
            GithubError::RateLimited | GithubError::Unavailable | GithubError::Unexpected(_) => {
                Self::GithubUnavailable
            }
        }
    }
}

impl From<&IngestError> for Failure {
    fn from(error: &IngestError) -> Self {
        match error {
            IngestError::Github(error) => error.into(),
            IngestError::ArchiveTooLarge { .. } => Self::ArchiveTooLarge,
            IngestError::UnpackedTooLarge { .. } => Self::UnpackedTooLarge,
            IngestError::KeptTooLarge { .. } => Self::KeptTooLarge,
            IngestError::TooManyFiles { .. } => Self::TooManyFiles,
            IngestError::TooManyEntries { .. } => Self::TooManyEntries,
            IngestError::DownloadTimeout { .. } => Self::DownloadTimeout,
            IngestError::InvalidArchive(_) => Self::InvalidArchive,
            IngestError::ReaderFailed => Self::Internal,
        }
    }
}

impl From<&StoreError> for Failure {
    fn from(error: &StoreError) -> Self {
        match error {
            StoreError::TooLarge(_) => Self::ResultTooLarge,
            _ => Self::Internal,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_code_reads_back_as_its_failure() {
        for failure in ALL {
            assert_eq!(Failure::from_code(failure.code()), failure);
        }
        assert_eq!(Failure::from_code("unknown"), Failure::Internal);
    }

    #[test]
    fn only_limits_have_one() {
        let limits = Limits::default();
        assert_eq!(Failure::TooManyFiles.limit(&limits), Some(50_000));
        assert_eq!(
            Failure::ArchiveTooLarge.limit(&limits),
            Some(limits.archive_bytes)
        );
        assert_eq!(Failure::DownloadTimeout.limit(&limits), None);
        assert_eq!(Failure::Internal.limit(&limits), None);
    }

    #[test]
    fn codes_are_distinct() {
        let mut codes: Vec<&str> = ALL.iter().map(|failure| failure.code()).collect();
        codes.sort_unstable();
        codes.dedup();
        assert_eq!(codes.len(), ALL.len());
    }
}
