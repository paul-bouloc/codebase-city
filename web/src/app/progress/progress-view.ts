import { exactCount } from '../../ui/display/count-format'
import { BUILD_STEPS, type BuildStep, type ProgressOutcome } from '../../ui/feedback/analysis-steps'
import type { Live, Photo } from './photo'
import {
  downloaded,
  files,
  imports,
  inLine,
  islands,
  keptAndSkipped,
  megabytes,
  sizeLimit,
  waited,
} from './progress-text'

/** What the figure beside the steps shows: the sea, then the example city rising, then the city. */
export type FigureStage = 'sea' | 'islands' | 'first' | 'full' | 'city'

export interface ProgressView {
  // The step in progress, or the one that failed or was cancelled.
  step: BuildStep
  outcome: Exclude<ProgressOutcome, 'reconnecting'>
  meta: Partial<Record<BuildStep, string>>
  detail: Partial<Record<BuildStep, string>>
  bar: { value: number; max: number; label: string } | null
  stage: FigureStage
  // While GitHub holds the download back.
  resumesAt: Date | null
}

// The server's fine steps, then its coarse stages when only the database is read.
const STEPS: Record<string, BuildStep> = {
  downloading: 'downloading',
  parsing: 'parsing',
  resolving: 'resolving',
  mapping: 'mapping',
  storing: 'building',
}
const STAGES: Record<string, BuildStep> = {
  downloading: 'downloading',
  analyzing: 'parsing',
  storing: 'building',
}

// Where each failure stops the list: the archive's own limits while it arrives, the files' while
// they are sorted. The others stop wherever the analysis was.
const FAILED_AT: Record<string, BuildStep> = {
  not_found: 'downloading',
  empty: 'downloading',
  github_unavailable: 'downloading',
  archive_too_large: 'downloading',
  download_timeout: 'downloading',
  unpacked_too_large: 'reading',
  kept_too_large: 'reading',
  too_many_files: 'reading',
  too_many_entries: 'reading',
  invalid_archive: 'reading',
}

const STAGE_OF: Record<BuildStep, FigureStage> = {
  queued: 'sea',
  downloading: 'sea',
  reading: 'islands',
  parsing: 'islands',
  resolving: 'first',
  mapping: 'first',
  building: 'full',
}

/** The figure's stage while `step` is under way. */
export function figureStageOf(step: BuildStep): FigureStage {
  return STAGE_OF[step]
}

/** "Placing 1,234 buildings", while the city is built; none without a file. */
export function placing(live: Live): string | null {
  const buildings = live.filesToParse ?? live.keptFiles
  return buildings > 0
    ? `Placing ${exactCount(buildings)} ${buildings === 1 ? 'building' : 'buildings'}`
    : null
}

/** The step the analysis is at, from its figures if any, else from its stage. */
function stepAt(photo: Photo, live: Live | null): BuildStep {
  const fine = live?.step ? STEPS[live.step] : undefined
  const coarse = photo.stage ? STAGES[photo.stage] : undefined
  return fine ?? coarse ?? 'downloading'
}

function currentStep(photo: Photo, live: Live | null): BuildStep {
  switch (photo.state) {
    case 'queued':
    case 'cancelled':
      return 'queued'
    case 'building':
    case 'done':
      return photo.state === 'done' ? 'building' : stepAt(photo, live)
    case 'failed':
      return (photo.failure && FAILED_AT[photo.failure]) || stepAt(photo, live)
  }
}

/** The figure a step over a limit shows: "512 MB +", "50,000 +". */
function overLimit(failure: string, limit: number): string {
  const bytes = ['archive_too_large', 'unpacked_too_large', 'kept_too_large'].includes(failure)
  return `${bytes ? sizeLimit(limit) : exactCount(limit)} +`
}

/**
 * The list of steps, its figures and the figure's stage, from a photo and the last figures seen
 * (`keptLive`). A step the photos skipped (too short to get one) reads as done once a later one
 * comes.
 */
export function progressView(photo: Photo, live: Live | null): ProgressView {
  const step = currentStep(photo, live)
  const resumesAt = photo.state === 'building' ? (live?.githubResumesAt ?? null) : null
  const outcome: ProgressView['outcome'] =
    photo.state === 'queued' || photo.state === 'building'
      ? resumesAt
        ? 'paused'
        : 'running'
      : photo.state
  const meta: ProgressView['meta'] = {}
  const detail: ProgressView['detail'] = {}
  let bar: ProgressView['bar'] = null
  const at = BUILD_STEPS.indexOf(step)
  const done = (id: BuildStep) => outcome === 'done' || BUILD_STEPS.indexOf(id) < at

  // Queued.
  if (step === 'queued' && photo.state === 'queued' && photo.position !== null) {
    meta.queued = inLine(photo.position)
  } else if (photo.state === 'cancelled') {
    meta.queued = 'cancelled'
  } else if (done('queued') && photo.startedAt) {
    meta.queued = waited(photo.queuedAt, photo.startedAt)
  }

  if (live) {
    // Downloading, while the files are sorted as the archive arrives.
    if (step === 'downloading' && photo.state !== 'failed') {
      const bytes = downloaded(live.downloadedBytes, live.totalBytes)
      meta.downloading = outcome === 'paused' ? `paused at ${bytes}` : bytes
      if (live.keptFiles > 0 || live.skippedFiles > 0) {
        detail.downloading = keptAndSkipped(live.keptFiles, live.skippedFiles)
      }
    } else if (done('downloading') && live.downloadedBytes > 0) {
      meta.downloading = `${megabytes(live.downloadedBytes)} MB`
    }
    if (done('reading')) {
      meta.reading = files(live.keptFiles)
      detail.reading = keptAndSkipped(live.keptFiles, live.skippedFiles)
    }
    // Parsing.
    const toParse = live.filesToParse
    if (step === 'parsing' && photo.state === 'building') {
      meta.parsing = toParse
        ? `${exactCount(live.parsedFiles)} / ${files(toParse)}`
        : files(live.parsedFiles)
      if (toParse) {
        bar = { value: live.parsedFiles, max: toParse, label: 'Files parsed' }
      }
    } else if (done('parsing') && (toParse ?? live.parsedFiles) > 0) {
      meta.parsing = files(toParse ?? live.parsedFiles)
    }
    // Resolving imports.
    if (step === 'resolving' && photo.state === 'building') {
      meta.resolving = imports(live.resolvedImports)
    } else if (done('resolving')) {
      const total = live.importsToResolve ?? live.resolvedImports
      if (total > 0 || live.islands !== null) {
        meta.resolving = imports(total)
      }
    }
    if (done('mapping') && live.islands !== null) {
      meta.mapping = islands(live.islands)
    }
    // Building the city.
    const buildings = placing(live)
    if (step === 'building' && photo.state === 'building' && buildings) {
      meta.building = buildings
    }
  }
  if (step === 'mapping' && photo.state === 'building') {
    meta.mapping = 'Finding the layers…'
  }

  if (photo.state === 'failed') {
    // Only a failure over a limit has one.
    meta[step] =
      photo.failure && photo.limit !== null ? overLimit(photo.failure, photo.limit) : 'stopped'
  }

  return {
    step,
    outcome,
    meta,
    detail,
    bar,
    stage: photo.state === 'done' ? 'city' : STAGE_OF[step],
    resumesAt,
  }
}
