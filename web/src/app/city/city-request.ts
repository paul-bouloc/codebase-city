import { queryOptions } from '@tanstack/react-query'
import { decodeResult } from '../../data/decode-result'
import type { AnalysisResult } from '../../data/generated/AnalysisResult'
import type { RepoName } from '../routes/repo-name'

/** The city of a repository, or none yet. */
export type CityAnswer = { kind: 'city'; result: AnalysisResult } | { kind: 'none' }

type Fetch = (url: string, init?: RequestInit) => Promise<Response>

/**
 * Asks the server for the latest city of a repository: from its database only, never GitHub, so a
 * built city opens even when GitHub is down. The browser revalidates with the `ETag` and undoes
 * the brotli itself. A city that fails to decode throws, as a server error does.
 */
export async function fetchCity(
  { owner, repo }: RepoName,
  signal?: AbortSignal,
  fetchFn: Fetch = fetch,
): Promise<CityAnswer> {
  const url = `/api/cities/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`
  const response = await fetchFn(url, { signal, headers: { Accept: 'application/json' } })
  if (response.status === 404) {
    return { kind: 'none' }
  }
  if (!response.ok) {
    throw new Error(`${url} answered ${response.status}`)
  }
  return { kind: 'city', result: decodeResult(await response.json()) }
}

/**
 * The query of a city, the same wherever it is shown (now the repository's page alone): a city
 * never changes under the screen, and leaving it frees its memory. TanStack keeps the longest
 * `gcTime` of a query's observers, so none may ask for more.
 */
export function cityQuery(name: RepoName) {
  return queryOptions({
    queryKey: ['city', name.owner.toLowerCase(), name.repo.toLowerCase()],
    queryFn: ({ signal }) => fetchCity(name, signal),
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
    refetchOnWindowFocus: false,
  })
}

/** The city of one commit a link names, or gone: past the retention, or no commit at all. */
export type CityAtAnswer = { kind: 'city'; result: AnalysisResult } | { kind: 'gone' }

/**
 * Asks the server for the city of one commit (`/{owner}/{repo}/at/{sha}`). A commit no longer
 * kept (404) and a sha the server refuses (400) are both gone: the page shows the latest instead.
 */
export async function fetchCityAt(
  { owner, repo }: RepoName,
  sha: string,
  signal?: AbortSignal,
  fetchFn: Fetch = fetch,
): Promise<CityAtAnswer> {
  const url = `/api/cities/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/at/${encodeURIComponent(sha)}`
  const response = await fetchFn(url, { signal, headers: { Accept: 'application/json' } })
  if (response.status === 404 || response.status === 400) {
    return { kind: 'gone' }
  }
  if (!response.ok) {
    throw new Error(`${url} answered ${response.status}`)
  }
  return { kind: 'city', result: decodeResult(await response.json()) }
}

/** The query of a commit's city: kept and freed as the latest one is. */
export function cityAtQuery(name: RepoName, sha: string) {
  return queryOptions({
    queryKey: ['city', name.owner.toLowerCase(), name.repo.toLowerCase(), 'at', sha.toLowerCase()],
    queryFn: ({ signal }) => fetchCityAt(name, sha, signal),
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
    refetchOnWindowFocus: false,
  })
}
