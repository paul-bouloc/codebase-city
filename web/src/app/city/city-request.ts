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
