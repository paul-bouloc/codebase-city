import type { TimelineQueue, TimelineStep } from '../../ui/admin/StepTimeline'
import { formatDuration } from '../../ui/admin/step-timeline'
import { exactCount, percent } from '../../ui/display/count-format'
import type { StepState } from '../../ui/feedback/analysis-steps'
import type { AnalysisDetail, AnalysisReport, ReportStep } from './analyses-api'
import { failureLabel } from './analyses-text'
import { startedLabel } from './users-text'

export const STEP_LABELS: Record<ReportStep, string> = {
  downloading: 'Downloading',
  reading: 'Reading files',
  parsing: 'Parsing',
  resolving: 'Resolving imports',
  mapping: 'Mapping the architecture',
  building: 'Building the city',
}

const KIB = 1024
const MIB = 1024 * KIB
const GIB = 1024 * MIB

const sizes = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 })

/** "740 KB", "2.1 MB", "1.4 GB", in powers of 1,024 as the limits are. */
export function byteSize(bytes: number): string {
  if (bytes < KIB) {
    return `${exactCount(bytes)} B`
  }
  if (bytes < MIB) {
    return `${sizes.format(bytes / KIB)} KB`
  }
  if (bytes < GIB) {
    const value = bytes / MIB
    return `${value < 10 ? sizes.format(value) : exactCount(Math.round(value))} MB`
  }
  return `${sizes.format(bytes / GIB)} GB`
}

function plural(count: number, one: string, many: string): string {
  return `${exactCount(count)} ${count === 1 ? one : many}`
}

/** What a step measured, once it ended: "38 MB archive", "6 islands · 5 layers". */
function stepDetail(step: ReportStep, report: AnalysisReport): string | undefined {
  const { sizes: size, files, graph } = report
  switch (step) {
    case 'downloading':
      return size.archive === null ? undefined : `${byteSize(size.archive)} archive`
    case 'reading':
      return files
        ? `${exactCount(files.kept)} kept · ${exactCount(skipped(report))} skipped`
        : undefined
    case 'parsing':
      return files ? plural(files.parsed, 'file', 'files') : undefined
    case 'resolving':
      return graph
        ? `${plural(graph.imports, 'import', 'imports')} · ${resolvedShare(graph)} resolved`
        : undefined
    case 'mapping':
      return graph
        ? `${plural(graph.islands, 'island', 'islands')} · ${plural(graph.layers, 'layer', 'layers')}`
        : undefined
    case 'building':
      return size.city === null || size.stored === null
        ? undefined
        : `city ${byteSize(size.city)} · ${byteSize(size.stored)} stored`
  }
}

/** Files left out at reading, whatever the reason. */
function skipped(report: AnalysisReport): number {
  const files = report.files
  return files ? files.vendored + files.minified + files.binary + files.deep : 0
}

function resolvedShare(graph: { imports: number; resolved: number }): string {
  return graph.imports === 0 ? '0%' : percent(graph.resolved / graph.imports)
}

export interface Timeline {
  queue: TimelineQueue
  steps: TimelineStep[]
  // The end of the axis, in seconds.
  total: number
}

/**
 * The analysis's steps on one time axis, from the end of its time in line. `runMs` is how long
 * its last run has gone on: all of it once over, the time so far while it builds. A step the run
 * never reached is hollow; the one it stopped at shows why.
 */
export function timelineOf(detail: AnalysisDetail, runMs: number, waitedMs: number): Timeline {
  const { analysis } = detail
  const report = detail.report
  // Queued again after a run cut short: that run's report is not this one's.
  const spans = analysis.state === 'queued' ? [] : (report?.steps ?? [])
  const steps = (Object.keys(STEP_LABELS) as ReportStep[]).map((key): TimelineStep => {
    const span = spans.find((candidate) => candidate.step === key)
    const label = STEP_LABELS[key]
    if (!span || !report) {
      return { key, label, state: 'upcoming' }
    }
    const endMs = span.endMs ?? Math.max(runMs, span.startMs)
    const start = span.startMs / 1000
    const duration = (endMs - span.startMs) / 1000
    if (span.endMs !== null || analysis.state === 'done') {
      return { key, label, state: 'done', start, duration, detail: stepDetail(key, report) }
    }
    const stopped: Record<string, StepState> = {
      building: 'current',
      failed: 'failed',
      cancelled: 'cancelled',
    }
    const state = stopped[analysis.state] ?? 'current'
    return {
      key,
      label,
      state,
      start,
      duration,
      detail: state === 'current' ? undefined : failureLabel(analysis),
    }
  })
  return {
    queue: { label: 'Queued', seconds: waitedMs / 1000, detail: 'waited in line' },
    steps,
    total: runMs / 1000,
  }
}

/**
 * Whether the page draws the timeline: once a run told its steps, or while the analysis waits or
 * was cancelled in line, when the time in line is all there is to show.
 */
export function hasTimeline(detail: AnalysisDetail): boolean {
  const { analysis } = detail
  return (
    detail.report !== null ||
    analysis.state === 'queued' ||
    (analysis.state === 'cancelled' && analysis.startedAt === null)
  )
}

/** Under the timeline: how to read it. */
export function timelineNote(totalSeconds: number): string {
  return `Bars on one time axis from the end of the queue (0:00) to the end (${formatDuration(totalSeconds)}). Hatched: time in line, not counted in duration. The archive is read as it arrives: Reading files is what is left once it is in.`
}

/** "2 analyses (large repository)", "refunded", "free for its launcher". */
export function costPhrase(
  analysis: Pick<AnalysisDetail['analysis'], 'state' | 'cost' | 'charged' | 'launcher'>,
): string {
  const units = plural(analysis.cost, 'analysis', 'analyses')
  if (!analysis.charged) {
    return `free for ${analysis.launcher ?? 'its launcher'}, ${units} for the site’s cap`
  }
  if (analysis.state === 'failed' || analysis.state === 'cancelled') {
    return 'refunded'
  }
  if (analysis.state === 'done' && analysis.cost === 0) {
    // Launched by a tool, or found built: nobody paid.
    return 'no cost'
  }
  const large = analysis.cost > 1 ? ' (large repository)' : ''
  return analysis.state === 'done' ? `cost ${units}${large}` : `${units} reserved`
}

function timeOf(date: Date, timeZone?: string): string {
  return new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone }).format(
    date,
  )
}

/**
 * The line of facts under the head: who, when, how long, what it cost. "Started by lena-okafor ·
 * Today 10:42 AM · finished 10:45 AM · 2:31 of work after 1:12 in line · cost 2 analyses".
 */
export function factsLine(
  detail: AnalysisDetail,
  runMs: number,
  waitedMs: number,
  now: Date,
  timeZone?: string,
): string {
  const { analysis } = detail
  const parts: string[] = []
  if (analysis.launcher) {
    parts.push(`Started by ${analysis.launcher}`)
  }
  parts.push(startedLabel(analysis.queuedAt, now, timeZone))
  const waited = formatDuration(waitedMs / 1000)
  if (analysis.state === 'queued') {
    parts.push(`${waited} in line so far`)
  } else {
    if (detail.finishedAt) {
      parts.push(
        `${analysis.state === 'done' ? 'finished' : 'ended'} ${timeOf(detail.finishedAt, timeZone)}`,
      )
    }
    if (analysis.startedAt === null) {
      // Cancelled in line: no work to count.
      parts.push(`${waited} in line`)
    } else {
      const work = formatDuration(runMs / 1000)
      const sofar = analysis.state === 'building' ? ' so far' : ''
      parts.push(`${work} of work${sofar} after ${waited} in line`)
    }
  }
  parts.push(costPhrase(analysis))
  return parts.join(' · ')
}

/** Whether the run measured anything at all: a run stopped at once has no cards to show. */
export function measuredAnything(report: AnalysisReport): boolean {
  return (
    report.files !== null ||
    report.graph !== null ||
    Object.values(report.sizes).some((bytes) => bytes !== null)
  )
}

export interface Figure {
  label: string
  value: string
}

const NOT_MEASURED = '—'

function size(bytes: number | null, limit?: number): string {
  if (bytes === null) {
    return NOT_MEASURED
  }
  return limit === undefined ? byteSize(bytes) : `${byteSize(bytes)} of ${byteSize(limit)}`
}

/** The Sizes card: each size against its limit, as the run went by them. */
export function sizeFigures(report: AnalysisReport): Figure[] {
  const { sizes: measured, limits } = report
  return [
    { label: 'Archive', value: size(measured.archive, limits.archiveBytes) },
    { label: 'Unpacked', value: size(measured.unpacked, limits.unpackedBytes) },
    { label: 'Kept source', value: size(measured.kept, limits.keptBytes) },
    { label: 'City', value: size(measured.city) },
    { label: 'Stored city', value: size(measured.stored) },
  ]
}

/** The Files card: what became of each file. Generated files are kept. */
export function fileFigures(report: AnalysisReport): Figure[] {
  const files = report.files
  const value = (count: number | undefined) =>
    count === undefined ? NOT_MEASURED : exactCount(count)
  return [
    { label: 'Kept', value: value(files?.kept) },
    {
      label: 'Read',
      value: files
        ? `${exactCount(files.read)} of ${exactCount(report.limits.keptFiles)}`
        : NOT_MEASURED,
    },
    { label: 'of which generated', value: value(files?.generated) },
    { label: 'Too large to read', value: value(files?.tooLarge) },
    { label: 'Not analyzed (language)', value: value(files?.notAnalyzed) },
    { label: 'Skipped · vendored', value: value(files?.vendored) },
    { label: 'Skipped · minified', value: value(files?.minified) },
    { label: 'Skipped · binary', value: value(files?.binary) },
    { label: 'Skipped · too deep', value: value(files?.deep) },
  ]
}

/** The Graph card: imports, cycles, and what goes against the layers. */
export function graphFigures(report: AnalysisReport): Figure[] {
  const graph = report.graph
  if (!graph) {
    return [
      'Imports found',
      'Resolved to a file',
      'External',
      'Cycles',
      'Upward imports',
      'Files with no imports',
    ].map((label) => ({ label, value: NOT_MEASURED }))
  }
  return [
    { label: 'Imports found', value: exactCount(graph.imports) },
    {
      label: 'Resolved to a file',
      value: `${exactCount(graph.resolved)} · ${resolvedShare(graph)}`,
    },
    { label: 'External', value: exactCount(graph.external) },
    {
      label: 'Cycles',
      value:
        graph.cycles === 0
          ? '0'
          : `${exactCount(graph.cycles)} · ${plural(graph.cycleFiles, 'file', 'files')}`,
    },
    { label: 'Upward imports', value: exactCount(graph.upward) },
    { label: 'Files with no imports', value: exactCount(graph.isolated) },
  ]
}
