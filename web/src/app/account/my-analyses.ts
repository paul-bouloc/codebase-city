import { infiniteQueryOptions } from '@tanstack/react-query'
import type { AnalysisStatus } from '../../ui/display/Badge'
import { type FailedAnalysisState, failedAnalysisState } from '../repo/failed-analysis'

/** One analysis the signed-in user launched, as `GET /api/me/analyses` lists it. */
export interface HistoryEntry {
  id: number
  // `owner/name`, as stored when it was built.
  repo: string
  queuedAt: Date
  state: AnalysisStatus
  // 1 reserved while it waits or runs, its final cost once done, 0 once failed or cancelled.
  cost: number
  // An administrator's retry: it took nothing from them.
  free: boolean
}

/** A page of the history, newest first. */
export interface HistoryPage {
  // In the whole history (90 days), not only this page.
  total: number
  usedThisMonth: number
  entries: HistoryEntry[]
  // What to ask for the next page; null after the last.
  next: number | null
}

export class HistoryResponseError extends Error {}

/** The session ended while the page was open: only signing in again can help. */
export class HistorySignedOutError extends HistoryResponseError {}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>

const STATES: readonly AnalysisStatus[] = ['queued', 'building', 'done', 'failed', 'cancelled']

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function fail(what: string): never {
  throw new HistoryResponseError(`Unexpected ${what} from /api/me/analyses`)
}

function readEntry(value: unknown): HistoryEntry {
  if (!isRecord(value) || !count(value.id) || !count(value.cost)) {
    fail('analysis')
  }
  const { repo, queuedAt, state } = value
  if (typeof repo !== 'string' || !repo.includes('/')) {
    fail('repository')
  }
  const date = typeof queuedAt === 'string' ? new Date(queuedAt) : null
  if (!date || Number.isNaN(date.getTime())) {
    fail('date')
  }
  if (!STATES.includes(state as AnalysisStatus)) {
    fail('state')
  }
  return {
    id: value.id,
    repo,
    queuedAt: date,
    state: state as AnalysisStatus,
    cost: value.cost,
    free: value.free === true,
  }
}

/** Checks the body of a 200 from `GET /api/me/analyses`. */
export function readHistoryPage(body: unknown): HistoryPage {
  if (!isRecord(body) || !count(body.total) || !count(body.usedThisMonth)) {
    fail('answer')
  }
  if (!Array.isArray(body.analyses)) {
    fail('analyses')
  }
  const { next } = body
  if (!(next === null || (count(next) && next > 0))) {
    fail('next page')
  }
  return {
    total: body.total,
    usedThisMonth: body.usedThisMonth,
    entries: body.analyses.map(readEntry),
    next,
  }
}

/** Asks for a page of the history: the first, or the one after the analysis `before`. */
export async function fetchHistoryPage(
  before: number | null,
  signal?: AbortSignal,
  fetchFn: Fetch = fetch,
): Promise<HistoryPage> {
  const url = before === null ? '/api/me/analyses' : `/api/me/analyses?before=${before}`
  const response = await fetchFn(url, { signal, headers: { Accept: 'application/json' } })
  if (response.status === 401) {
    throw new HistorySignedOutError('/api/me/analyses answered 401')
  }
  if (!response.ok) {
    throw new HistoryResponseError(`/api/me/analyses answered ${response.status}`)
  }
  return readHistoryPage(await response.json())
}

/**
 * The history of the user `login`, ten analyses at a time. Read on arrival and again when the
 * tab comes back, every page shown; never followed live.
 */
export function historyQuery(login: string) {
  return infiniteQueryOptions({
    queryKey: ['account-analyses', login],
    queryFn: ({ pageParam, signal }) => fetchHistoryPage(pageParam, signal),
    initialPageParam: null as number | null,
    getNextPageParam: (last: HistoryPage) => last.next,
    retry: false,
    // Offline, fail at once (the alert and Try again) rather than wait for the network.
    networkMode: 'always',
  })
}

const TEXT = {
  none: 'None yet',
  refunded: 'Refunded',
  free: 'Free',
}

function analyses(n: number): string {
  return n === 1 ? '1 analysis' : `${n.toLocaleString('en-US')} analyses`
}

/** "6 analyses · 4 used this month", or "None yet" for an empty history. */
export function historyCount(total: number, usedThisMonth: number): string {
  if (total === 0) {
    return TEXT.none
  }
  return `${analyses(total)} · ${usedThisMonth.toLocaleString('en-US')} used this month`
}

/**
 * "1 analysis", "2 analyses", "Refunded" once failed or cancelled, or "Free" for an
 * administrator's retry, which never took anything, whatever became of it.
 */
export function costLabel(entry: Pick<HistoryEntry, 'state' | 'cost' | 'free'>): string {
  if (entry.free) {
    return TEXT.free
  }
  return entry.state === 'failed' || entry.state === 'cancelled'
    ? TEXT.refunded
    : analyses(entry.cost)
}

/** "Oct 28, 2026 · 10:42 AM", in the browser's time zone. */
export function entryDate(date: Date, timeZone?: string): string {
  const day = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone,
  }).format(date)
  const time = new Intl.DateTimeFormat('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    timeZone,
  }).format(date)
  return `${day} · ${time}`
}

/** "Showing 10 of 34". */
export function showingLine(shown: number, total: number): string {
  return `Showing ${shown.toLocaleString('en-US')} of ${total.toLocaleString('en-US')}`
}

/**
 * Where a row leads: the repository's page, which shows the city, follows the build under way or
 * offers to build again. A failed build passes itself in the navigation's state, so the page shows
 * how it ended.
 */
export function entryLink(entry: Pick<HistoryEntry, 'id' | 'repo' | 'state'>): {
  href: string
  state: FailedAnalysisState | null
} {
  return {
    href: `/${entry.repo}`,
    state: entry.state === 'failed' ? failedAnalysisState(entry.id) : null,
  }
}

/** What a click on a row's link says, as far as opening it goes. */
export interface LinkClick {
  button: number
  metaKey: boolean
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
}

/**
 * Whether a click opens a failed build in this tab, with the build in the navigation's state. A
 * new tab or window (a modifier, the middle button) opens the plain page: the state stays here.
 */
export function opensFailedHere(click: LinkClick, state: FailedAnalysisState | null): boolean {
  const elsewhere = click.metaKey || click.ctrlKey || click.shiftKey || click.altKey
  return state !== null && click.button === 0 && !elsewhere
}
