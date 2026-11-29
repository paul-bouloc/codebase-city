//! How the last run of an analysis went, for the admin: when each step
//! began and ended, and what it measured. The worker writes it as the run
//! goes, so a failed or running analysis tells as much as it got through.

use analyzer::files::{Language, SourceFile, keeps_content};
use model::AnalysisResult;
use serde::{Deserialize, Serialize};

use crate::ingest::{Ingested, Limits};

/// A step of a run, in the order they come.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    /// From the start to the last byte of the archive. The archive is read
    /// as it arrives.
    Downloading,
    /// The end of the reading, once the whole archive is in.
    Reading,
    Parsing,
    Resolving,
    /// The graph, roles, islands, layers, layout and tour.
    Mapping,
    /// Encoding the city, drawing its preview and storing it.
    Building,
}

/// When a step began and ended, in milliseconds from the start of the run.
/// A step without an end was under way when the report was last written:
/// the one a failure or a cancellation stopped.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Span {
    pub step: Phase,
    pub start_ms: u64,
    pub end_ms: Option<u64>,
}

/// The guards the run went by, which its sizes are read against.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunLimits {
    pub archive_bytes: u64,
    pub unpacked_bytes: u64,
    pub kept_bytes: u64,
    pub kept_files: u32,
}

impl From<&Limits> for RunLimits {
    fn from(limits: &Limits) -> Self {
        Self {
            archive_bytes: limits.archive_bytes,
            unpacked_bytes: limits.unpacked_bytes,
            kept_bytes: limits.kept_bytes,
            kept_files: limits.kept_files,
        }
    }
}

/// Sizes in bytes, each once measured.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sizes {
    pub archive: Option<u64>,
    pub unpacked: Option<u64>,
    /// Content kept in memory for the analyzer.
    pub kept: Option<u64>,
    /// The city as JSON, before compression.
    pub city: Option<u64>,
    /// The city as stored.
    pub stored: Option<u64>,
}

/// The files of the commit, once read.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileCounts {
    /// Files of the city, generated ones included.
    pub kept: u32,
    /// Of them, files whose content was kept: the ones the limit counts.
    pub read: u32,
    /// Of them, files in an analyzed language, which the analyzer parses.
    pub parsed: u32,
    pub generated: u32,
    /// In an analyzed language but too large to read: counted in lines.
    pub too_large: u32,
    /// In a language the analyzer does not read.
    pub not_analyzed: u32,
    pub vendored: u32,
    pub minified: u32,
    pub binary: u32,
    /// More folders deep than the analyzer indexes.
    pub deep: u32,
}

/// The imports and the architecture, once mapped.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphCounts {
    pub imports: u32,
    /// Resolved to a file or folder of the repository.
    pub resolved: u32,
    /// Of a dependency outside the repository.
    pub external: u32,
    pub cycles: u32,
    /// Files in a cycle; a file is in one cycle at most.
    pub cycle_files: u32,
    /// Production imports that go up the layers.
    pub upward: u32,
    /// Files in an analyzed language that import nothing of the repository,
    /// neither a file nor a folder.
    pub isolated: u32,
    pub islands: u32,
    /// The highest layer; 0 without layers.
    pub layers: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub limits: RunLimits,
    /// The steps reached, in order.
    pub steps: Vec<Span>,
    pub sizes: Sizes,
    pub files: Option<FileCounts>,
    pub graph: Option<GraphCounts>,
}

impl Report {
    /// A run that starts downloading.
    pub fn start(limits: &Limits) -> Self {
        Self {
            limits: limits.into(),
            steps: vec![Span {
                step: Phase::Downloading,
                start_ms: 0,
                end_ms: None,
            }],
            sizes: Sizes::default(),
            files: None,
            graph: None,
        }
    }

    /// Ends the step under way at `at_ms` and starts `step`; false when it
    /// changes nothing. A step already reached is not started again: the
    /// analyzer tells the step it is in with each count.
    pub fn enter(&mut self, step: Phase, at_ms: u64) -> bool {
        if self.steps.last().is_some_and(|last| last.step >= step) {
            return false;
        }
        self.close(at_ms);
        let start_ms = self
            .steps
            .last()
            .and_then(|last| last.end_ms)
            .unwrap_or(at_ms);
        self.steps.push(Span {
            step,
            start_ms,
            end_ms: None,
        });
        true
    }

    /// Ends the step under way at `at_ms`, never before it began.
    pub fn close(&mut self, at_ms: u64) {
        if let Some(last) = self.steps.last_mut()
            && last.end_ms.is_none()
        {
            last.end_ms = Some(at_ms.max(last.start_ms));
        }
    }

    /// What reading the archive measured.
    pub fn read(&mut self, ingested: &Ingested) {
        self.sizes.archive = Some(ingested.archive_bytes);
        self.sizes.unpacked = Some(ingested.unpacked_bytes);
        self.sizes.kept = Some(ingested.kept_bytes);
        self.files = Some(file_counts(&ingested.files, &ingested.ignored));
    }

    /// What the analysis found.
    pub fn mapped(&mut self, result: &AnalysisResult) {
        self.graph = Some(graph_counts(result));
    }

    /// The city's sizes, as JSON and as stored.
    pub fn encoded(&mut self, city: usize, stored: usize) {
        self.sizes.city = Some(city as u64);
        self.sizes.stored = Some(stored as u64);
    }
}

fn count(n: usize) -> u32 {
    u32::try_from(n).unwrap_or(u32::MAX)
}

fn file_counts(files: &[SourceFile], ignored: &model::Ignored) -> FileCounts {
    let mut counts = FileCounts {
        kept: count(files.len()),
        vendored: ignored.vendored,
        minified: ignored.minified,
        binary: ignored.binary,
        deep: ignored.deep,
        ..FileCounts::default()
    };
    for file in files {
        let analyzed = file.language.is_analyzed();
        let read = file.content.is_some();
        counts.read += u32::from(read);
        counts.parsed += u32::from(analyzed && read);
        counts.generated += u32::from(file.generated);
        counts.too_large += u32::from(!read && keeps_content(&file.path));
        counts.not_analyzed += u32::from(!analyzed);
    }
    counts
}

fn graph_counts(result: &AnalysisResult) -> GraphCounts {
    let analyzed: Vec<bool> = result
        .languages
        .iter()
        .map(|name| Language::analyzed_named(name).is_some())
        .collect();
    let mut imports = vec![false; result.files.language.len()];
    for &from in &result.edges.from {
        if let Some(file) = imports.get_mut(from as usize) {
            *file = true;
        }
    }
    let isolated = result
        .files
        .language
        .iter()
        .zip(&imports)
        .filter(|&(&language, &imports)| {
            !imports && analyzed.get(language as usize).copied().unwrap_or(false)
        })
        .count();
    GraphCounts {
        imports: result.stats.imports_total,
        resolved: result.stats.imports_resolved,
        external: result.stats.imports_external,
        cycles: count(result.cycles.members.len()),
        cycle_files: count(result.cycles.members.iter().map(Vec::len).sum()),
        upward: result
            .links
            .production_upward
            .iter()
            .fold(0u32, |sum, &n| sum.saturating_add(n)),
        isolated: count(isolated),
        islands: count(result.islands.dir.len()),
        layers: result
            .islands
            .layer
            .iter()
            .flatten()
            .copied()
            .max()
            .unwrap_or(0),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn report() -> Report {
        Report::start(&Limits::default())
    }

    #[test]
    fn each_step_starts_where_the_last_one_ended() {
        let mut report = report();
        report.enter(Phase::Reading, 2_000);
        report.enter(Phase::Parsing, 2_300);
        report.enter(Phase::Building, 9_000);
        report.close(9_500);
        let spans: Vec<_> = report
            .steps
            .iter()
            .map(|span| (span.step, span.start_ms, span.end_ms))
            .collect();
        assert_eq!(
            spans,
            [
                (Phase::Downloading, 0, Some(2_000)),
                (Phase::Reading, 2_000, Some(2_300)),
                (Phase::Parsing, 2_300, Some(9_000)),
                (Phase::Building, 9_000, Some(9_500)),
            ]
        );
    }

    #[test]
    fn a_step_reached_is_not_started_again() {
        let mut report = report();
        assert!(report.enter(Phase::Resolving, 1_000));
        assert!(!report.enter(Phase::Parsing, 1_200));
        assert!(!report.enter(Phase::Resolving, 1_300));
        assert_eq!(report.steps.len(), 2);
        assert_eq!(report.steps[1].end_ms, None);
    }

    #[test]
    fn a_step_never_ends_before_it_began() {
        let mut report = report();
        report.enter(Phase::Reading, 500);
        report.close(100);
        assert_eq!(report.steps[1].end_ms, Some(500));
    }

    #[test]
    fn the_files_are_counted_by_what_became_of_them() {
        let file = |path: &str, generated, content: Option<&[u8]>| SourceFile {
            path: path.to_owned(),
            language: Language::of(path),
            lines: 1,
            generated,
            content: content.map(<[u8]>::to_vec),
        };
        let files = [
            file("src/a.ts", false, Some(b"a")),
            file("src/b.ts", true, Some(b"b")),
            file("src/huge.ts", false, None),
            file("package.json", false, Some(b"{}")),
            file("README.md", false, None),
        ];
        let ignored = model::Ignored {
            vendored: 3,
            minified: 2,
            binary: 1,
            deep: 4,
        };
        let counts = file_counts(&files, &ignored);
        assert_eq!(
            counts,
            FileCounts {
                kept: 5,
                read: 3,
                parsed: 2,
                generated: 1,
                too_large: 1,
                not_analyzed: 2,
                vendored: 3,
                minified: 2,
                binary: 1,
                deep: 4,
            }
        );
    }

    #[test]
    fn it_reads_back_as_written() {
        let mut report = report();
        report.enter(Phase::Reading, 10);
        report.sizes.archive = Some(42);
        report.graph = Some(GraphCounts {
            cycle_files: 3,
            ..GraphCounts::default()
        });
        let json = serde_json::to_value(&report).unwrap();
        assert_eq!(json["steps"][1]["step"], "reading");
        assert_eq!(json["steps"][0]["endMs"], 10);
        assert_eq!(json["graph"]["cycleFiles"], 3);
        assert_eq!(json["limits"]["keptFiles"], Limits::default().kept_files);
        assert_eq!(serde_json::from_value::<Report>(json).unwrap(), report);
    }
}
