/** Where an analysis stands, as one `progress` event of `GET /api/analyses/{id}/events` tells it. */
export interface Photo {
  repo: string
  state: AnalysisState
  // `downloading`, `analyzing`, `storing`: the coarse stage the database keeps.
  stage: string | null
  failure: string | null
  // The limit in force its failure went over, in bytes or files.
  limit: number | null
  // Once cancelled: by its launcher or an administrator; null when unknown.
  cancelledBy: 'launcher' | 'admin' | null
  // In the queue, from 1.
  position: number | null
  queuedAt: Date
  startedAt: Date | null
  finishedAt: Date | null
  // For its launcher only: whether its analysis was given back.
  refunded: boolean | null
  // For its launcher only: what it takes from their quota. 1 is reserved until the repository is
  // downloaded, then it is the real cost.
  cost: number | null
  // While the analysis runs on the instance that answers; none otherwise.
  live: Live | null
}

export type AnalysisState = 'queued' | 'building' | 'done' | 'failed' | 'cancelled'

/** The analyzer's figures as they move. */
export interface Live {
  // `downloading`, `parsing`, `resolving`, `mapping`, `storing`.
  step: string | null
  downloadedBytes: number
  totalBytes: number | null
  keptFiles: number
  skippedFiles: number
  parsedFiles: number
  filesToParse: number | null
  resolvedImports: number
  importsToResolve: number | null
  islands: number | null
  githubResumesAt: Date | null
}

export class PhotoError extends Error {}

const STATES: readonly AnalysisState[] = ['queued', 'building', 'done', 'failed', 'cancelled']

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function fail(field: string): never {
  throw new PhotoError(`unexpected ${field} in a progress event`)
}

function text(value: unknown, field: string): string {
  return typeof value === 'string' ? value : fail(field)
}

function maybeText(value: unknown, field: string): string | null {
  return value == null ? null : text(value, field)
}

function count(value: unknown, field: string): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fail(field)
}

function maybeCount(value: unknown, field: string): number | null {
  return value == null ? null : count(value, field)
}

function date(value: unknown, field: string): Date {
  const read = new Date(text(value, field))
  return Number.isNaN(read.getTime()) ? fail(field) : read
}

function maybeDate(value: unknown, field: string): Date | null {
  return value == null ? null : date(value, field)
}

function readLive(value: unknown): Live {
  if (!isRecord(value)) {
    fail('live')
  }
  return {
    step: maybeText(value.step, 'step'),
    downloadedBytes: count(value.downloadedBytes, 'downloadedBytes'),
    totalBytes: maybeCount(value.totalBytes, 'totalBytes'),
    keptFiles: count(value.keptFiles, 'keptFiles'),
    skippedFiles: count(value.skippedFiles, 'skippedFiles'),
    parsedFiles: count(value.parsedFiles, 'parsedFiles'),
    filesToParse: maybeCount(value.filesToParse, 'filesToParse'),
    resolvedImports: count(value.resolvedImports, 'resolvedImports'),
    importsToResolve: maybeCount(value.importsToResolve, 'importsToResolve'),
    islands: maybeCount(value.islands, 'islands'),
    githubResumesAt: maybeDate(value.githubResumesAt, 'githubResumesAt'),
  }
}

/** Reads the data of a `progress` event; anything unexpected throws a `PhotoError`. */
export function readPhoto(body: unknown): Photo {
  if (!isRecord(body)) {
    fail('event')
  }
  const state = text(body.state, 'state')
  if (!STATES.includes(state as AnalysisState)) {
    fail('state')
  }
  return {
    repo: text(body.repo, 'repo'),
    state: state as AnalysisState,
    stage: maybeText(body.stage, 'stage'),
    failure: maybeText(body.failure, 'failure'),
    limit: maybeCount(body.limit, 'limit'),
    cancelledBy:
      body.cancelledBy === 'launcher' || body.cancelledBy === 'admin' ? body.cancelledBy : null,
    position: maybeCount(body.position, 'position'),
    queuedAt: date(body.queuedAt, 'queuedAt'),
    startedAt: maybeDate(body.startedAt, 'startedAt'),
    finishedAt: maybeDate(body.finishedAt, 'finishedAt'),
    refunded: typeof body.refunded === 'boolean' ? body.refunded : null,
    cost: maybeCount(body.cost, 'cost'),
    live: body.live == null ? null : readLive(body.live),
  }
}

/**
 * The figures to show: the new ones, or the last ones seen when the photo has none (an analysis
 * over has no live figures any more, yet its steps keep their results).
 */
export function keptLive(previous: Live | null, photo: Photo): Live | null {
  return photo.live ?? previous
}
