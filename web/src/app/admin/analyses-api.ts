import { keepPreviousData, queryOptions } from '@tanstack/react-query'
import type { AnalysisStatus } from '../../ui/display/Badge'
import { ADMIN_KEY } from '../session/use-session'
import {
  AdminNotFoundError,
  AdminResponseError,
  count,
  type Fetch,
  fail,
  getJson,
  isRecord,
  text,
} from './admin-api'

export const ANALYSIS_STATES: readonly AnalysisStatus[] = [
  'queued',
  'building',
  'done',
  'failed',
  'cancelled',
]

/** The states an address asks for, as `analysesUrl` writes them; all of them when it names none. */
export function statesFrom(status: string | null): readonly AnalysisStatus[] {
  const asked = status?.split(',') ?? []
  const known = ANALYSIS_STATES.filter((state) => asked.includes(state))
  return known.length > 0 ? known : ANALYSIS_STATES
}

/** The page of the analyses that failed. */
export const FAILURES_HREF = '/admin/analyses?status=failed'

/** How far back the list looks, by when the analyses were queued. */
export type AnalysisPeriod = 'today' | '7d' | '30d' | 'all'

/** The period the list starts with, and the server's when none is asked. */
export const DEFAULT_PERIOD: AnalysisPeriod = '30d'

/** An analysis as the admin's table shows it. */
export interface AdminAnalysis {
  id: number
  repo: string
  sha: string
  // The launcher's login; null for a tool, or once the account is gone.
  launcher: string | null
  state: AnalysisStatus
  // `downloading`, `analyzing` or `storing`, while it builds.
  stage: string | null
  // Its failure code, and the limit in force it went over (bytes or files).
  failure: string | null
  limit: number | null
  cost: number
  // False for an admin's retry: free for its launcher, counted for the site.
  charged: boolean
  cancelledBy: 'launcher' | 'admin' | null
  // The analysis a retry of this one queued or joined.
  retriedAs: number | null
  queuedAt: Date
  startedAt: Date | null
  // From its start to its end, or to the answer while it builds.
  durationMs: number | null
  // Files of its city, once its last run read the commit.
  files: number | null
}

export interface AnalysesFilter {
  // None shows nothing.
  states: readonly AnalysisStatus[]
  period: AnalysisPeriod
  user: string
  repo: string
  // From 1.
  page: number
}

export interface AnalysesList {
  total: number
  page: number
  pageSize: number
  analyses: AdminAnalysis[]
}

const ROUTE = '/api/admin/analyses'

export function date(value: unknown, route: string): Date {
  const parsed = typeof value === 'string' ? new Date(value) : null
  if (!parsed || Number.isNaN(parsed.getTime())) {
    fail('date', route)
  }
  return parsed
}

export function maybeCount(value: unknown): value is number | null {
  return value === null || count(value)
}

export function readAnalysis(value: unknown, route = ROUTE): AdminAnalysis {
  if (
    !isRecord(value) ||
    !count(value.id) ||
    typeof value.repo !== 'string' ||
    typeof value.sha !== 'string' ||
    !text(value.launcher) ||
    !ANALYSIS_STATES.includes(value.state as AnalysisStatus) ||
    !text(value.stage) ||
    !text(value.failure) ||
    !maybeCount(value.limit) ||
    !count(value.cost) ||
    typeof value.charged !== 'boolean' ||
    !(
      value.cancelledBy === null ||
      value.cancelledBy === 'launcher' ||
      value.cancelledBy === 'admin'
    ) ||
    !maybeCount(value.retriedAs) ||
    !maybeCount(value.durationMs) ||
    !maybeCount(value.files)
  ) {
    fail('analysis', route)
  }
  return {
    id: value.id,
    repo: value.repo,
    sha: value.sha,
    launcher: value.launcher as string | null,
    state: value.state as AnalysisStatus,
    stage: value.stage as string | null,
    failure: value.failure as string | null,
    limit: value.limit as number | null,
    cost: value.cost,
    charged: value.charged,
    cancelledBy: value.cancelledBy as AdminAnalysis['cancelledBy'],
    retriedAs: value.retriedAs as number | null,
    queuedAt: date(value.queuedAt, route),
    startedAt: value.startedAt === null ? null : date(value.startedAt, route),
    durationMs: value.durationMs as number | null,
    files: value.files as number | null,
  }
}

/** Checks the body of a 200 from `GET /api/admin/analyses`. */
export function readAnalysesPage(body: unknown): AnalysesList {
  if (
    !isRecord(body) ||
    !count(body.total) ||
    !count(body.page) ||
    !count(body.pageSize) ||
    body.pageSize === 0 ||
    !Array.isArray(body.analyses)
  ) {
    fail('answer', ROUTE)
  }
  return {
    total: body.total,
    page: body.page,
    pageSize: body.pageSize,
    analyses: body.analyses.map((value: unknown) => readAnalysis(value)),
  }
}

/** The address of a page of analyses: only what differs from the defaults. */
export function analysesUrl(filter: AnalysesFilter): string {
  const params = new URLSearchParams()
  if (filter.states.length < ANALYSIS_STATES.length) {
    // In their usual order, so one choice has one address.
    params.set('status', ANALYSIS_STATES.filter((state) => filter.states.includes(state)).join(','))
  }
  if (filter.period !== DEFAULT_PERIOD) {
    params.set('period', filter.period)
  }
  const user = filter.user.trim()
  if (user) {
    params.set('user', user)
  }
  const repo = filter.repo.trim()
  if (repo) {
    params.set('repo', repo)
  }
  if (filter.page > 1) {
    params.set('page', String(filter.page))
  }
  const query = params.toString()
  return query ? `${ROUTE}?${query}` : ROUTE
}

export const ANALYSES_KEY = [...ADMIN_KEY, 'analyses'] as const

// While an analysis shown waits or builds, the list is read again this often.
export const LIVE_EVERY = 10_000

/** Whether a page shows an analysis that is not over yet. */
export function underWay(list: AnalysesList | undefined): boolean {
  return (
    list?.analyses.some(
      (analysis) => analysis.state === 'queued' || analysis.state === 'building',
    ) ?? false
  )
}

/** A page of analyses; the page shown stays while the next one comes. */
export function analysesQuery(filter: AnalysesFilter, fetchFn: Fetch = fetch) {
  const url = analysesUrl(filter)
  return queryOptions({
    queryKey: [...ANALYSES_KEY, 'list', url],
    queryFn: async ({ signal }) => readAnalysesPage(await getJson(url, signal, fetchFn)),
    retry: false,
    networkMode: 'always',
    placeholderData: keepPreviousData,
    refetchInterval: (query) => (underWay(query.state.data) ? LIVE_EVERY : false),
  })
}

/** What the admin does to an analysis. */
export type AnalysisAction = 'cancel' | 'retry'

/** What an action did, with the analysis it is about now; none once the city is found stored. */
export type AnalysisActed =
  | { outcome: 'cancelled' | 'queued' | 'joined'; analysis: AdminAnalysis }
  | { outcome: 'stored'; analysis: null }

/** The analysis had moved on: ended, or retried already. Nothing was done. */
export class AnalysisMovedOnError extends AdminResponseError {}

/** No analysis has this id any more: its repository was removed. Nothing was done. */
export class AnalysisGoneError extends AdminResponseError {}

/** A retry refused: its launcher is blocked. Nothing was done. */
export class LauncherBlockedError extends AdminResponseError {}

const OUTCOMES = ['cancelled', 'queued', 'joined', 'stored'] as const

/** Checks the body of a 200 from an action on an analysis. */
export function readAnalysisActed(body: unknown): AnalysisActed {
  const route = 'an action on an analysis'
  if (!isRecord(body) || !OUTCOMES.includes(body.outcome as AnalysisActed['outcome'])) {
    fail('answer', route)
  }
  if (body.outcome === 'stored') {
    return { outcome: 'stored', analysis: null }
  }
  return {
    outcome: body.outcome as 'cancelled' | 'queued' | 'joined',
    analysis: readAnalysis(body.analysis, route),
  }
}

/** Cancels or retries the analysis `id`. */
export async function actOnAnalysis(
  id: number,
  action: AnalysisAction,
  fetchFn: Fetch = fetch,
): Promise<AnalysisActed> {
  const url = `${ROUTE}/${id}/${action}`
  const response = await fetchFn(url, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: '{}',
  })
  if (response.status === 404) {
    const body: unknown = await response.json().catch(() => null)
    if (isRecord(body) && body.code === 'no_such_analysis') {
      throw new AnalysisGoneError(`${url}: no such analysis`)
    }
    throw new AdminNotFoundError(`${url} answered 404`)
  }
  if (response.status === 409) {
    const body: unknown = await response.json().catch(() => null)
    if (isRecord(body) && body.code === 'launcher_blocked') {
      throw new LauncherBlockedError(`${url}: its launcher is blocked`)
    }
    throw new AnalysisMovedOnError(`${url}: the analysis moved on`)
  }
  if (!response.ok) {
    throw new AdminResponseError(`${url} answered ${response.status}`)
  }
  return readAnalysisActed(await response.json())
}

/** The steps of a run, in the order they come. */
export const REPORT_STEPS = [
  'downloading',
  'reading',
  'parsing',
  'resolving',
  'mapping',
  'building',
] as const

export type ReportStep = (typeof REPORT_STEPS)[number]

/** When a step began and ended, in ms from the start of the run; no end while under way. */
export interface ReportSpan {
  step: ReportStep
  startMs: number
  endMs: number | null
}

/** The guards the run went by. */
export interface ReportLimits {
  archiveBytes: number
  unpackedBytes: number
  keptBytes: number
  keptFiles: number
}

/** Sizes in bytes, each once measured. */
export interface ReportSizes {
  archive: number | null
  unpacked: number | null
  kept: number | null
  // The city as JSON, then as stored.
  city: number | null
  stored: number | null
}

/** The files of the commit, once read. */
export interface ReportFiles {
  kept: number
  read: number
  parsed: number
  generated: number
  tooLarge: number
  notAnalyzed: number
  vendored: number
  minified: number
  binary: number
  deep: number
}

/** The imports and the architecture, once mapped. */
export interface ReportGraph {
  imports: number
  resolved: number
  external: number
  cycles: number
  cycleFiles: number
  upward: number
  isolated: number
  islands: number
  layers: number
}

/** How the last run of an analysis went. */
export interface AnalysisReport {
  limits: ReportLimits
  steps: ReportSpan[]
  sizes: ReportSizes
  files: ReportFiles | null
  graph: ReportGraph | null
}

/** One analysis as its page shows it. */
export interface AnalysisDetail {
  analysis: AdminAnalysis
  finishedAt: Date | null
  // Time in line: to the start of its last run, to the answer while it waits, or to its end if it
  // never started.
  queuedMs: number | null
  // None for an analysis run before reports were kept.
  report: AnalysisReport | null
  cityStored: boolean
}

const DETAIL_ROUTE = 'an analysis'

function counts<K extends string>(value: unknown, keys: readonly K[], what: string) {
  if (!isRecord(value) || !keys.every((key) => count(value[key]))) {
    fail(what, DETAIL_ROUTE)
  }
  return Object.fromEntries(keys.map((key) => [key, value[key]])) as Record<K, number>
}

function readSpan(value: unknown): ReportSpan {
  if (
    !isRecord(value) ||
    !REPORT_STEPS.includes(value.step as ReportStep) ||
    !count(value.startMs) ||
    !maybeCount(value.endMs)
  ) {
    fail('step', DETAIL_ROUTE)
  }
  return {
    step: value.step as ReportStep,
    startMs: value.startMs,
    endMs: value.endMs as number | null,
  }
}

function readReport(value: unknown): AnalysisReport {
  if (!isRecord(value) || !Array.isArray(value.steps) || !isRecord(value.sizes)) {
    fail('report', DETAIL_ROUTE)
  }
  const sizes = value.sizes
  const sizeKeys = ['archive', 'unpacked', 'kept', 'city', 'stored'] as const
  if (!sizeKeys.every((key) => sizes[key] === undefined || maybeCount(sizes[key]))) {
    fail('sizes', DETAIL_ROUTE)
  }
  return {
    limits: counts(
      value.limits,
      ['archiveBytes', 'unpackedBytes', 'keptBytes', 'keptFiles'] as const,
      'limits',
    ),
    steps: value.steps.map(readSpan),
    sizes: Object.fromEntries(
      sizeKeys.map((key) => [key, (sizes[key] as number | null | undefined) ?? null]),
    ) as unknown as ReportSizes,
    files:
      value.files == null
        ? null
        : counts(
            value.files,
            [
              'kept',
              'read',
              'parsed',
              'generated',
              'tooLarge',
              'notAnalyzed',
              'vendored',
              'minified',
              'binary',
              'deep',
            ] as const,
            'files',
          ),
    graph:
      value.graph == null
        ? null
        : counts(
            value.graph,
            [
              'imports',
              'resolved',
              'external',
              'cycles',
              'cycleFiles',
              'upward',
              'isolated',
              'islands',
              'layers',
            ] as const,
            'graph',
          ),
  }
}

/** Checks the body of a 200 from `GET /api/admin/analyses/{id}`. */
export function readAnalysisDetail(body: unknown): AnalysisDetail {
  if (
    !isRecord(body) ||
    !text(body.finishedAt) ||
    !maybeCount(body.queuedMs) ||
    typeof body.cityStored !== 'boolean'
  ) {
    fail('answer', DETAIL_ROUTE)
  }
  return {
    analysis: readAnalysis(body.analysis, DETAIL_ROUTE),
    finishedAt: body.finishedAt === null ? null : date(body.finishedAt, DETAIL_ROUTE),
    queuedMs: body.queuedMs as number | null,
    report: body.report == null ? null : readReport(body.report),
    cityStored: body.cityStored,
  }
}

/** The address of an analysis's page in the admin. */
export function analysisHref(id: number): string {
  return `/admin/analyses/${id}`
}

export function analysisKey(id: number) {
  return [...ANALYSES_KEY, 'detail', id] as const
}

// While the analysis waits or builds, its page is read again this often.
export const DETAIL_LIVE_EVERY = 5_000

function notOver(detail: AnalysisDetail | undefined): boolean {
  const state = detail?.analysis.state
  return state === 'queued' || state === 'building'
}

/** One analysis. An unknown id is an answer, never asked again on its own. */
export function analysisDetailQuery(id: number, fetchFn: Fetch = fetch) {
  return queryOptions({
    queryKey: analysisKey(id),
    queryFn: async ({ signal }) => {
      const url = `${ROUTE}/${id}`
      const response = await fetchFn(url, { signal, headers: { Accept: 'application/json' } })
      if (response.status === 404) {
        const body: unknown = await response.json().catch(() => null)
        if (isRecord(body) && body.code === 'no_such_analysis') {
          throw new AnalysisGoneError(`${url}: no such analysis`)
        }
        throw new AdminNotFoundError(`${url} answered 404`)
      }
      if (!response.ok) {
        throw new AdminResponseError(`${url} answered ${response.status}`)
      }
      return readAnalysisDetail(await response.json())
    },
    retry: false,
    retryOnMount: false,
    networkMode: 'always',
    refetchInterval: (query) => (notOver(query.state.data) ? DETAIL_LIVE_EVERY : false),
  })
}
