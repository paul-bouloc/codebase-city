import { queryOptions } from '@tanstack/react-query'
import { ADMIN_KEY } from '../session/use-session'
import { count, type Fetch, fail, getJson, isRecord } from './admin-api'
import { type AdminAnalysis, date, maybeCount, readAnalysis } from './analyses-api'

/** The few kinds of failure the dashboard tells apart. */
export const FAILURE_FAMILIES = ['tooLarge', 'timeout', 'github', 'internal'] as const
export type FailureFamily = (typeof FAILURE_FAMILIES)[number]
export type Failures = Record<FailureFamily, number>

/** What was launched on one day, UTC. */
export interface DashboardDay {
  // "2026-12-25"
  day: string
  // What counts in the site's limit: a large repository is several.
  units: number
  launched: number
  // Done or failed.
  ended: number
  cpuMs: number
  failures: Failures
}

/** An analysis nothing looks after any more. */
export interface StuckAnalysis {
  // It waits while nothing starts, or its build stopped answering.
  by: 'waiting' | 'silent'
  id: number
  repo: string
  since: Date
  forMs: number
}

export interface Dashboard {
  // When the server read it.
  at: Date
  resetsAt: Date
  siteLimit: number
  alerts: {
    stuck: StuckAnalysis | null
    // Too many of the last analyses that ended failed.
    failing: { failures: Failures; of: number } | null
    // The site's limit was reached early in the day.
    limitReachedAt: Date | null
  }
  line: { building: number; queued: number; oldestMs: number | null }
  // Users seen, and accounts opened, today.
  active: number
  signedUp: number
  // Every day of the last 30, today last.
  days: DashboardDay[]
  today: DashboardDay
  storage: {
    databaseBytes: number
    // Null when the server was not told.
    volumeBytes: number | null
    cities: number
    averageBytes: number | null
  }
  latest: AdminAnalysis[]
}

const ROUTE = '/api/admin/dashboard'

function readFailures(value: unknown): Failures {
  if (!isRecord(value)) {
    fail('failures', ROUTE)
  }
  const { tooLarge, timeout, github, internal } = value
  if (!count(tooLarge) || !count(timeout) || !count(github) || !count(internal)) {
    fail('failures', ROUTE)
  }
  return { tooLarge, timeout, github, internal }
}

function readDay(value: unknown): DashboardDay {
  if (
    !isRecord(value) ||
    typeof value.day !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value.day) ||
    !count(value.units) ||
    !count(value.launched) ||
    !count(value.ended) ||
    !count(value.cpuMs)
  ) {
    fail('day', ROUTE)
  }
  return {
    day: value.day,
    units: value.units,
    launched: value.launched,
    ended: value.ended,
    cpuMs: value.cpuMs,
    failures: readFailures(value.failures),
  }
}

function readStuck(value: unknown): StuckAnalysis {
  if (
    !isRecord(value) ||
    (value.by !== 'waiting' && value.by !== 'silent') ||
    !count(value.id) ||
    typeof value.repo !== 'string' ||
    !count(value.forMs)
  ) {
    fail('alert', ROUTE)
  }
  return {
    by: value.by,
    id: value.id,
    repo: value.repo,
    since: date(value.since, ROUTE),
    forMs: value.forMs,
  }
}

function readAlerts(value: unknown): Dashboard['alerts'] {
  if (!isRecord(value)) {
    fail('alerts', ROUTE)
  }
  const { stuck, failing, limitReachedAt } = value
  if (failing !== null && (!isRecord(failing) || !count(failing.of))) {
    fail('alert', ROUTE)
  }
  return {
    stuck: stuck === null ? null : readStuck(stuck),
    failing:
      failing === null
        ? null
        : { failures: readFailures(failing.failures), of: failing.of as number },
    limitReachedAt: limitReachedAt === null ? null : date(limitReachedAt, ROUTE),
  }
}

/** Checks the body of a 200 from `GET /api/admin/dashboard`. */
export function readDashboard(body: unknown): Dashboard {
  if (
    !isRecord(body) ||
    !count(body.siteLimit) ||
    !count(body.active) ||
    !count(body.signedUp) ||
    !isRecord(body.line) ||
    !count(body.line.building) ||
    !count(body.line.queued) ||
    !maybeCount(body.line.oldestMs) ||
    !isRecord(body.storage) ||
    !count(body.storage.databaseBytes) ||
    !maybeCount(body.storage.volumeBytes) ||
    !count(body.storage.cities) ||
    !maybeCount(body.storage.averageBytes) ||
    !Array.isArray(body.days) ||
    !Array.isArray(body.latest)
  ) {
    fail('answer', ROUTE)
  }
  const days = body.days.map(readDay)
  const today = days.at(-1)
  if (!today) {
    fail('days', ROUTE)
  }
  return {
    at: date(body.at, ROUTE),
    resetsAt: date(body.resetsAt, ROUTE),
    siteLimit: body.siteLimit,
    alerts: readAlerts(body.alerts),
    line: {
      building: body.line.building,
      queued: body.line.queued,
      oldestMs: body.line.oldestMs,
    },
    active: body.active,
    signedUp: body.signedUp,
    days,
    today,
    storage: {
      databaseBytes: body.storage.databaseBytes,
      volumeBytes: body.storage.volumeBytes,
      cities: body.storage.cities,
      averageBytes: body.storage.averageBytes,
    },
    latest: body.latest.map((value: unknown) => readAnalysis(value, ROUTE)),
  }
}

/** How often the page is read again, while its tab is in front. */
export const REFRESH_EVERY = 30_000

export function dashboardQuery(fetchFn: Fetch = fetch) {
  return queryOptions({
    queryKey: [...ADMIN_KEY, 'dashboard'],
    queryFn: async ({ signal }) => readDashboard(await getJson(ROUTE, signal, fetchFn)),
    retry: false,
    retryOnMount: false,
    networkMode: 'always',
    // A first reading that fails waits for a retry: read again by itself, its error would give way
    // to the loading state each time.
    refetchInterval: (query) => (query.state.data ? REFRESH_EVERY : false),
  })
}
