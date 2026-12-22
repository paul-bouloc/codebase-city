import { keepPreviousData, queryOptions } from '@tanstack/react-query'
import { ADMIN_KEY } from '../session/use-session'
import {
  AdminNotFoundError,
  AdminResponseError,
  count,
  type Fetch,
  fail,
  getJson,
  isRecord,
} from './admin-api'

/** Which cities the list shows. */
export type CitiesShown = 'all' | 'featured' | 'hidden'

export const CITIES_SHOWN: readonly CitiesShown[] = ['all', 'featured', 'hidden']

/** A stored commit of a city. */
export interface StoredCommit {
  sha: string
  committedAt: Date
  // Its results and their previews.
  bytes: number
}

/** A stored city as the admin's table shows it. */
export interface AdminCity {
  // "owner/name", as GitHub spells it.
  repo: string
  // The one served first, then the older ones.
  commits: StoredCommit[]
  bytes: number
  // Over the last 30 days, today included.
  views: number
  lastViewedAt: Date | null
  // From 1; null when not featured.
  featuredRank: number | null
  hidden: boolean
}

export interface CitiesFilter {
  shown: CitiesShown
  search: string
  // From 1.
  page: number
}

export interface CitiesList {
  total: number
  page: number
  pageSize: number
  cities: AdminCity[]
  // Every stored city, whatever the filter, and what they weigh.
  stored: number
  storedBytes: number
}

const ROUTE = '/api/admin/cities'

function date(value: unknown, route: string): Date {
  const parsed = typeof value === 'string' ? new Date(value) : null
  if (!parsed || Number.isNaN(parsed.getTime())) {
    fail('date', route)
  }
  return parsed
}

function readCommit(value: unknown): StoredCommit {
  if (!isRecord(value) || typeof value.sha !== 'string' || !count(value.bytes)) {
    fail('commit', ROUTE)
  }
  return { sha: value.sha, committedAt: date(value.committedAt, ROUTE), bytes: value.bytes }
}

function readCity(value: unknown): AdminCity {
  if (
    !isRecord(value) ||
    typeof value.repo !== 'string' ||
    !Array.isArray(value.commits) ||
    value.commits.length === 0 ||
    !count(value.bytes) ||
    !count(value.views) ||
    !(value.featuredRank === null || (count(value.featuredRank) && value.featuredRank > 0)) ||
    typeof value.hidden !== 'boolean'
  ) {
    fail('city', ROUTE)
  }
  return {
    repo: value.repo,
    commits: value.commits.map(readCommit),
    bytes: value.bytes,
    views: value.views,
    lastViewedAt: value.lastViewedAt == null ? null : date(value.lastViewedAt, ROUTE),
    featuredRank: value.featuredRank as number | null,
    hidden: value.hidden,
  }
}

/** Checks the body of a 200 from `GET /api/admin/cities`. */
export function readCitiesPage(body: unknown): CitiesList {
  if (
    !isRecord(body) ||
    !count(body.total) ||
    !count(body.page) ||
    !count(body.pageSize) ||
    body.pageSize === 0 ||
    !Array.isArray(body.cities) ||
    !count(body.stored) ||
    !count(body.storedBytes)
  ) {
    fail('answer', ROUTE)
  }
  return {
    total: body.total,
    page: body.page,
    pageSize: body.pageSize,
    cities: body.cities.map(readCity),
    stored: body.stored,
    storedBytes: body.storedBytes,
  }
}

/** The address of a page of cities: only what differs from the defaults. */
export function citiesUrl(filter: CitiesFilter): string {
  const params = new URLSearchParams()
  if (filter.shown !== 'all') {
    params.set('shown', filter.shown)
  }
  const search = filter.search.trim()
  if (search) {
    params.set('search', search)
  }
  if (filter.page > 1) {
    params.set('page', String(filter.page))
  }
  const query = params.toString()
  return query ? `${ROUTE}?${query}` : ROUTE
}

export const CITIES_KEY = [...ADMIN_KEY, 'cities'] as const
export const FEATURED_KEY = [...CITIES_KEY, 'featured'] as const

/** A page of cities; the page shown stays while the next one comes. */
export function citiesQuery(filter: CitiesFilter, fetchFn: Fetch = fetch) {
  const url = citiesUrl(filter)
  return queryOptions({
    queryKey: [...CITIES_KEY, 'list', url],
    queryFn: async ({ signal }) => readCitiesPage(await getJson(url, signal, fetchFn)),
    retry: false,
    retryOnMount: false,
    networkMode: 'always',
    placeholderData: keepPreviousData,
  })
}

/** Checks the body of a 200 from `GET` or `PUT /api/admin/cities/featured`. */
export function readFeatured(body: unknown): string[] {
  if (
    !isRecord(body) ||
    !Array.isArray(body.featured) ||
    !body.featured.every((repo) => typeof repo === 'string')
  ) {
    fail('answer', `${ROUTE}/featured`)
  }
  return body.featured
}

/** The featured cities, first to last. */
export function featuredQuery(fetchFn: Fetch = fetch) {
  const url = `${ROUTE}/featured`
  return queryOptions({
    queryKey: FEATURED_KEY,
    queryFn: async ({ signal }) => readFeatured(await getJson(url, signal, fetchFn)),
    retry: false,
    retryOnMount: false,
    networkMode: 'always',
  })
}

/** No stored city has this name any more: purged meanwhile. */
export class CityGoneError extends AdminResponseError {}

/** The city is still stored, but not this commit: purged meanwhile. */
export class CommitGoneError extends AdminResponseError {}

/** A rebuild refused: GitHub no longer has the repository public, or it is empty. */
export class RepoUnavailableError extends AdminResponseError {}

async function send(
  url: string,
  method: 'POST' | 'PUT',
  body: unknown,
  fetchFn: Fetch,
): Promise<unknown> {
  const response = await fetchFn(url, {
    method,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (response.status === 404) {
    const answer: unknown = await response.json().catch(() => null)
    if (isRecord(answer) && answer.code === 'no_such_city') {
      throw new CityGoneError(`${url}: no such city`)
    }
    if (isRecord(answer) && answer.code === 'no_such_commit') {
      throw new CommitGoneError(`${url}: no such commit`)
    }
    throw new AdminNotFoundError(`${url} answered 404`)
  }
  if (response.status === 409) {
    const answer: unknown = await response.json().catch(() => null)
    if (isRecord(answer) && answer.code === 'repo_unavailable') {
      throw new RepoUnavailableError(`${url}: the repository is gone from GitHub`)
    }
  }
  if (!response.ok) {
    throw new AdminResponseError(`${url} answered ${response.status}`)
  }
  return response.json()
}

/** The address of a city's actions: each part of its name kept whole. */
function cityRoute(repo: string): string {
  const [owner = '', name = ''] = repo.split('/')
  return `${ROUTE}/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`
}

/** Makes `order` the featured cities, first to last; answers the order now in force. */
export async function saveFeatured(order: readonly string[], fetchFn: Fetch = fetch) {
  return readFeatured(await send(`${ROUTE}/featured`, 'PUT', { order }, fetchFn))
}

/** Hides a city from the gallery, or shows it again; answers whether it is hidden now. */
export async function saveHidden(
  repo: string,
  hidden: boolean,
  fetchFn: Fetch = fetch,
): Promise<boolean> {
  const url = `${cityRoute(repo)}/hidden`
  const body = await send(url, 'PUT', { hidden }, fetchFn)
  if (!isRecord(body) || typeof body.hidden !== 'boolean') {
    fail('answer', url)
  }
  return body.hidden
}

/** What a purge removed. */
export interface CityPurged {
  bytes: number
  // The whole city went, not one of its commits.
  whole: boolean
}

/** Purges `commit` of a city, or the whole city when null. */
export async function purgeCity(
  repo: string,
  commit: string | null,
  fetchFn: Fetch = fetch,
): Promise<CityPurged> {
  const url = `${cityRoute(repo)}/purge`
  const body = await send(url, 'POST', { commit, confirm: repo }, fetchFn)
  if (!isRecord(body) || !count(body.bytes) || typeof body.whole !== 'boolean') {
    fail('answer', url)
  }
  return { bytes: body.bytes, whole: body.whole }
}

/** What a rebuild led to: queued, joined an analysis under way, or nothing, the city up to date. */
export interface CityRebuilt {
  outcome: 'queued' | 'joined' | 'stored'
  sha: string
  analysis: number | null
}

/** Rebuilds a city at the last commit of its default branch, at no cost to anyone. */
export async function rebuildCity(repo: string, fetchFn: Fetch = fetch): Promise<CityRebuilt> {
  const url = `${cityRoute(repo)}/rebuild`
  const body = await send(url, 'POST', {}, fetchFn)
  if (
    !isRecord(body) ||
    !(body.outcome === 'queued' || body.outcome === 'joined' || body.outcome === 'stored') ||
    typeof body.sha !== 'string' ||
    !(body.analysis === null || count(body.analysis))
  ) {
    fail('answer', url)
  }
  return { outcome: body.outcome, sha: body.sha, analysis: body.analysis as number | null }
}
