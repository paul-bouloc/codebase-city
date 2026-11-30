import { describe, expect, it } from 'vitest'
import {
  fetchRepo,
  isGithubDown,
  RepoResponseError,
  readRepoDescription,
  repoQuery,
} from './repo-request'

const flask = {
  repo: 'pallets/flask',
  description: 'The Python micro framework for building web applications.',
  stars: 69800,
  language: 'Python',
  defaultBranch: 'main',
  head: { sha: 'abc', committedAt: '2026-11-27T10:00:00Z' },
  city: { sha: 'abc', analyzerVersion: '0.21.0', builtAt: '2026-11-26T10:00:00Z', upToDate: true },
  analysis: { id: 42, state: 'building', stage: 'analyzing', queuedAt: '2026-11-28T10:00:00Z' },
  launch: { maintenance: { until: null }, siteLimitReached: false },
}

const name = { owner: 'pallets', repo: 'flask' }

function answer(status: number, body: unknown = {}) {
  return async () => new Response(JSON.stringify(body), { status })
}

describe('readRepoDescription', () => {
  it('reads a full description', () => {
    const read = readRepoDescription(flask)
    expect(read.repo).toBe('pallets/flask')
    expect(read.head?.committedAt.toISOString()).toBe('2026-11-27T10:00:00.000Z')
    expect(read.city?.upToDate).toBe(true)
    expect(read.analysis?.id).toBe(42)
    // A repository no run measured: no cost to tell.
    expect(read.launch).toEqual({
      maintenance: { until: null },
      siteLimitReached: false,
      cost: null,
    })
  })

  it('reads an empty repository never built', () => {
    const read = readRepoDescription({
      ...flask,
      description: null,
      language: null,
      head: null,
      city: null,
      analysis: null,
      launch: { maintenance: null, siteLimitReached: true },
    })
    expect(read).toMatchObject({ head: null, city: null, analysis: null, description: null })
    expect(read.launch.siteLimitReached).toBe(true)
  })

  it('reads the cost of a measured repository, and refuses a wrong one', () => {
    const withCost = (cost: unknown) => ({ ...flask, launch: { ...flask.launch, cost } })
    expect(readRepoDescription(withCost({ units: 5, about: true })).launch.cost).toEqual({
      units: 5,
      about: true,
    })
    for (const cost of [{ units: 0, about: false }, { units: 1.5, about: true }, { units: 2 }]) {
      expect(() => readRepoDescription(withCost(cost))).toThrow()
    }
  })

  it('refuses a malformed answer', () => {
    for (const body of [
      null,
      { ...flask, repo: 3 },
      { ...flask, defaultBranch: null },
      { ...flask, city: { ...flask.city, builtAt: 'yesterday' } },
      { ...flask, launch: {} },
    ]) {
      expect(() => readRepoDescription(body)).toThrow(RepoResponseError)
    }
  })
})

describe('fetchRepo', () => {
  it('asks for the repository and reads the answer', async () => {
    const urls: string[] = []
    const read = await fetchRepo(name, undefined, async (url) => {
      urls.push(url)
      return new Response(JSON.stringify(flask))
    })
    expect(urls).toEqual(['/api/repos/pallets/flask'])
    expect(read.kind === 'repo' && read.repo.defaultBranch).toBe('main')
  })

  it('tells a missing repository from a failure', async () => {
    expect(await fetchRepo(name, undefined, answer(404))).toEqual({ kind: 'not-found' })
    await expect(fetchRepo(name, undefined, answer(503))).rejects.toThrow(RepoResponseError)
  })

  it('tells GitHub down from any other failure', async () => {
    const failure = (status: number, body: unknown) =>
      fetchRepo(name, undefined, answer(status, body)).catch((error: unknown) => error)
    expect(isGithubDown(await failure(503, { code: 'github_unavailable' }))).toBe(true)
    expect(isGithubDown(await failure(503, { code: 'unavailable' }))).toBe(false)
    expect(isGithubDown(await failure(500, { code: 'github_unavailable' }))).toBe(false)
    expect(isGithubDown(new TypeError('offline'))).toBe(false)
  })

  it('keys a repository whatever its case', () => {
    expect(repoQuery({ owner: 'Pallets', repo: 'Flask' }).queryKey).toEqual(
      repoQuery(name).queryKey,
    )
  })
})
