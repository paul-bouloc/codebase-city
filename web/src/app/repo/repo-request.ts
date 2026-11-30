import { queryOptions } from '@tanstack/react-query'
import type { RepoName } from '../routes/repo-name'

/** A repository as `GET /api/repos/{owner}/{repo}` describes it. */
export interface RepoDescription {
  // As GitHub spells it: its case, and its new name after a rename.
  repo: string
  description: string | null
  stars: number
  language: string | null
  defaultBranch: string
  // Null for an empty repository.
  head: { sha: string; committedAt: Date } | null
  city: { sha: string; analyzerVersion: string; builtAt: Date; upToDate: boolean } | null
  analysis: { id: number; state: string; stage: string | null; queuedAt: Date } | null
  launch: {
    maintenance: { until: Date | null } | null
    siteLimitReached: boolean
    // What building it will cost, from the last run that measured it; never a guess.
    cost: CostEstimate | null
  }
}

/** A measured cost: `about` when a new commit could change it. */
export interface CostEstimate {
  units: number
  about: boolean
}

/** A public repository, or none by that name (missing and private answer alike). */
export type RepoAnswer = { kind: 'repo'; repo: RepoDescription } | { kind: 'not-found' }

export class RepoResponseError extends Error {
  // The server could not reach GitHub, rather than failing on its own.
  readonly githubDown: boolean

  constructor(message: string, githubDown = false) {
    super(message)
    this.githubDown = githubDown
  }
}

/** Whether a failed description is GitHub's fault; the network or the server otherwise. */
export function isGithubDown(error: unknown): boolean {
  return error instanceof RepoResponseError && error.githubDown
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>

// GitHub's part of a description is kept a minute on the server: no need to ask sooner.
const DESCRIPTION_FRESH_MS = 60_000

/**
 * The query of a description, for whoever describes a repository: the home field now, a Build
 * page later, which then reads it from the cache. Beware: `city`, `analysis` and `launch` come
 * fresh from the database on the server, but a description up to a minute old is reused here.
 * A page that acts on them asks again (`staleTime: 0`).
 */
export function repoQuery(name: RepoName) {
  return queryOptions({
    queryKey: ['repo', name.owner.toLowerCase(), name.repo.toLowerCase()],
    queryFn: ({ signal }) => fetchRepo(name, signal),
    staleTime: DESCRIPTION_FRESH_MS,
    retry: false,
    // Offline, fail at once rather than wait for the network.
    networkMode: 'always',
  })
}

/** Asks the server to describe a repository; GitHub down or any other failure throws. */
export async function fetchRepo(
  { owner, repo }: RepoName,
  signal?: AbortSignal,
  fetchFn: Fetch = fetch,
): Promise<RepoAnswer> {
  const url = `/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`
  const response = await fetchFn(url, { signal, headers: { Accept: 'application/json' } })
  if (response.status === 404) {
    return { kind: 'not-found' }
  }
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null)
    const code = isRecord(body) ? body.code : null
    throw new RepoResponseError(
      `${url} answered ${response.status}`,
      response.status === 503 && code === 'github_unavailable',
    )
  }
  return { kind: 'repo', repo: readRepoDescription(await response.json()) }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function fail(what: string): never {
  throw new RepoResponseError(`Unexpected ${what} from /api/repos`)
}

function date(value: unknown, what: string): Date {
  const read = typeof value === 'string' ? new Date(value) : null
  if (!read || Number.isNaN(read.getTime())) {
    fail(what)
  }
  return read
}

function text(value: unknown, what: string): string {
  return typeof value === 'string' ? value : fail(what)
}

function maybeText(value: unknown, what: string): string | null {
  return value === null || value === undefined ? null : text(value, what)
}

/** Checks the body of a 200 from `GET /api/repos`. */
export function readRepoDescription(body: unknown): RepoDescription {
  if (!isRecord(body) || typeof body.stars !== 'number' || !isRecord(body.launch)) {
    fail('answer')
  }
  const { head, city, analysis, launch } = body
  const maintenance = launch.maintenance
  if (typeof launch.siteLimitReached !== 'boolean') {
    fail('launch')
  }
  if (head != null && !isRecord(head)) fail('head')
  if (city != null && (!isRecord(city) || typeof city.upToDate !== 'boolean')) fail('city')
  if (analysis != null && (!isRecord(analysis) || typeof analysis.id !== 'number')) fail('analysis')
  if (maintenance != null && !isRecord(maintenance)) fail('maintenance')
  const cost = launch.cost
  if (
    cost != null &&
    (!isRecord(cost) ||
      typeof cost.units !== 'number' ||
      !Number.isSafeInteger(cost.units) ||
      cost.units < 1 ||
      typeof cost.about !== 'boolean')
  ) {
    fail('cost')
  }
  return {
    repo: text(body.repo, 'repo'),
    description: maybeText(body.description, 'description'),
    stars: body.stars,
    language: maybeText(body.language, 'language'),
    defaultBranch: text(body.defaultBranch, 'branch'),
    head: head
      ? { sha: text(head.sha, 'head'), committedAt: date(head.committedAt, 'head date') }
      : null,
    city: city
      ? {
          sha: text(city.sha, 'city'),
          analyzerVersion: text(city.analyzerVersion, 'city'),
          builtAt: date(city.builtAt, 'city date'),
          upToDate: city.upToDate as boolean,
        }
      : null,
    analysis: analysis
      ? {
          id: analysis.id as number,
          state: text(analysis.state, 'analysis'),
          stage: maybeText(analysis.stage, 'analysis stage'),
          queuedAt: date(analysis.queuedAt, 'analysis date'),
        }
      : null,
    launch: {
      maintenance: maintenance
        ? {
            until: maintenance.until == null ? null : date(maintenance.until, 'maintenance date'),
          }
        : null,
      siteLimitReached: launch.siteLimitReached,
      cost: cost ? { units: cost.units as number, about: cost.about as boolean } : null,
    },
  }
}
