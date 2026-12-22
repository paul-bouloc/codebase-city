import { describe, expect, it } from 'vitest'
import { AdminNotFoundError, AdminResponseError } from './admin-api'
import {
  CityGoneError,
  CommitGoneError,
  citiesUrl,
  purgeCity,
  RepoUnavailableError,
  readCitiesPage,
  readFeatured,
  rebuildCity,
  saveFeatured,
  saveHidden,
} from './cities-api'

const SHA = '5f1c0de9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3'

const CITY = {
  repo: 'microsoft/vscode',
  commits: [
    { sha: SHA, committedAt: '2026-11-20T09:15:00Z', bytes: 2_202_010 },
    { sha: 'a'.repeat(40), committedAt: '2026-11-10T09:15:00Z', bytes: 1_900_000 },
  ],
  bytes: 4_102_010,
  views: 4812,
  lastViewedAt: '2026-11-29T15:58:00Z',
  featuredRank: 1,
  hidden: false,
}

const PAGE = {
  total: 1,
  page: 1,
  pageSize: 25,
  cities: [CITY],
  stored: 2410,
  storedBytes: 1_900_000_000,
}

function answer(status: number, body: unknown) {
  const calls: { url: string; init?: RequestInit }[] = []
  const fetchFn = async (url: string, init?: RequestInit) => {
    calls.push({ url, init })
    return new Response(JSON.stringify(body), { status })
  }
  return { calls, fetchFn }
}

describe('cities-api', () => {
  it('reads a page of cities', () => {
    const page = readCitiesPage(PAGE)
    expect(page.stored).toBe(2410)
    const [city] = page.cities
    expect(city?.commits[0]?.committedAt).toEqual(new Date('2026-11-20T09:15:00Z'))
    expect(city?.lastViewedAt).toEqual(new Date('2026-11-29T15:58:00Z'))
    expect(city?.featuredRank).toBe(1)
    const never = readCitiesPage({
      ...PAGE,
      cities: [{ ...CITY, lastViewedAt: null, featuredRank: null }],
    })
    expect(never.cities[0]?.lastViewedAt).toBeNull()
  })

  it('refuses what is not a page of cities', () => {
    for (const body of [
      { ...PAGE, stored: -1 },
      { ...PAGE, cities: [{ ...CITY, commits: [] }] },
      { ...PAGE, cities: [{ ...CITY, featuredRank: 0 }] },
      { ...PAGE, cities: [{ ...CITY, hidden: 'no' }] },
      { ...PAGE, pageSize: 0 },
    ]) {
      expect(() => readCitiesPage(body)).toThrow(AdminResponseError)
    }
    expect(() => readFeatured({ featured: [1] })).toThrow(AdminResponseError)
  })

  it('asks only for what differs from the defaults', () => {
    expect(citiesUrl({ shown: 'all', search: ' ', page: 1 })).toBe('/api/admin/cities')
    expect(citiesUrl({ shown: 'hidden', search: ' acme/ ', page: 2 })).toBe(
      '/api/admin/cities?shown=hidden&search=acme%2F&page=2',
    )
  })

  it('sends each change to its route', async () => {
    const featured = answer(200, { featured: ['a/b'] })
    expect(await saveFeatured(['a/b'], featured.fetchFn)).toEqual(['a/b'])
    expect(featured.calls[0]?.url).toBe('/api/admin/cities/featured')
    expect(featured.calls[0]?.init?.method).toBe('PUT')
    expect(featured.calls[0]?.init?.body).toBe('{"order":["a/b"]}')

    const hidden = answer(200, { hidden: true })
    expect(await saveHidden('acme/harbor', true, hidden.fetchFn)).toBe(true)
    expect(hidden.calls[0]?.url).toBe('/api/admin/cities/acme/harbor/hidden')

    const purged = answer(200, { bytes: 4_800_000, whole: true })
    expect(await purgeCity('acme/harbor', null, purged.fetchFn)).toEqual({
      bytes: 4_800_000,
      whole: true,
    })
    expect(purged.calls[0]?.init?.body).toBe('{"commit":null,"confirm":"acme/harbor"}')

    const rebuilt = answer(200, { outcome: 'queued', sha: SHA, analysis: 12 })
    expect(await rebuildCity('acme/harbor', rebuilt.fetchFn)).toEqual({
      outcome: 'queued',
      sha: SHA,
      analysis: 12,
    })
    expect(rebuilt.calls[0]?.url).toBe('/api/admin/cities/acme/harbor/rebuild')
  })

  it('tells a city gone, a repository gone from GitHub and an unknown route apart', async () => {
    await expect(
      purgeCity('acme/harbor', null, answer(404, { code: 'no_such_city' }).fetchFn),
    ).rejects.toThrow(CityGoneError)
    await expect(
      purgeCity('acme/harbor', 'b'.repeat(40), answer(404, { code: 'no_such_commit' }).fetchFn),
    ).rejects.toThrow(CommitGoneError)
    await expect(
      purgeCity('acme/harbor', null, answer(404, { code: 'not_found' }).fetchFn),
    ).rejects.toThrow(AdminNotFoundError)
    await expect(
      rebuildCity('acme/harbor', answer(409, { code: 'repo_unavailable' }).fetchFn),
    ).rejects.toThrow(RepoUnavailableError)
    const failed = rebuildCity('acme/harbor', answer(503, { code: 'unavailable' }).fetchFn)
    await expect(failed).rejects.toThrow(AdminResponseError)
    await expect(failed).rejects.not.toThrow(RepoUnavailableError)
  })
})
