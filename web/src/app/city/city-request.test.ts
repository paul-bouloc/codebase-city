import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import sample from '../../data/generated/sample-result.json'
import { cityAtQuery, cityQuery, fetchCity, fetchCityAt } from './city-request'

const NAME = { owner: 'pallets', repo: 'flask' }

function answering(status: number, body: unknown) {
  const asked: string[] = []
  const fetchFn = async (url: string) => {
    asked.push(url)
    return new Response(JSON.stringify(body), { status })
  }
  return { asked, fetchFn }
}

describe('fetchCity', () => {
  it('decodes the city', async () => {
    const { asked, fetchFn } = answering(200, sample)
    const answer = await fetchCity(NAME, undefined, fetchFn)
    expect(asked).toEqual(['/api/cities/pallets/flask'])
    expect(answer.kind).toBe('city')
  })

  it('reads a 404 as no city yet', async () => {
    const { fetchFn } = answering(404, { error: 'not_found' })
    expect(await fetchCity(NAME, undefined, fetchFn)).toEqual({ kind: 'none' })
  })

  it('fails on a server error or an unreadable city', async () => {
    await expect(fetchCity(NAME, undefined, answering(503, {}).fetchFn)).rejects.toThrow()
    await expect(fetchCity(NAME, undefined, answering(200, { nope: 1 }).fetchFn)).rejects.toThrow()
  })
})

describe('fetchCityAt', () => {
  const SHA = '1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d'

  it('decodes the city of the commit', async () => {
    const { asked, fetchFn } = answering(200, sample)
    const answer = await fetchCityAt(NAME, SHA, undefined, fetchFn)
    expect(asked).toEqual([`/api/cities/pallets/flask/at/${SHA}`])
    expect(answer.kind).toBe('city')
  })

  it('reads a commit no longer kept, or refused, as gone', async () => {
    for (const status of [404, 400]) {
      const { fetchFn } = answering(status, { code: 'version_gone' })
      expect(await fetchCityAt(NAME, SHA, undefined, fetchFn)).toEqual({ kind: 'gone' })
    }
    const { asked, fetchFn } = answering(400, {})
    await fetchCityAt(NAME, 'a/b?c', undefined, fetchFn)
    expect(asked).toEqual(['/api/cities/pallets/flask/at/a%2Fb%3Fc'])
  })

  it('fails on a server error', async () => {
    await expect(fetchCityAt(NAME, SHA, undefined, answering(503, {}).fetchFn)).rejects.toThrow()
  })

  it('is its own query, apart from the latest city', () => {
    expect(cityAtQuery(NAME, SHA.toUpperCase()).queryKey).toEqual([
      'city',
      'pallets',
      'flask',
      'at',
      SHA,
    ])
  })
})

describe('cityQuery', () => {
  it('frees a city once no page shows it, whoever asked for it', async () => {
    vi.useFakeTimers()
    try {
      const client = new QueryClient()
      const query = { ...cityQuery(NAME), queryFn: async () => ({ kind: 'none' }) as const }
      // Two screens showing the same city, one after the other.
      const first = new QueryObserver(client, { ...query, retry: false })
      const page = new QueryObserver(client, { ...query, retry: 1 })
      const stopHero = first.subscribe(() => {})
      const stopPage = page.subscribe(() => {})
      await vi.runAllTimersAsync()
      stopHero()
      stopPage()
      // Well before the 5 minutes TanStack keeps a query by default.
      await vi.advanceTimersByTimeAsync(1000)
      expect(client.getQueryCache().find({ queryKey: query.queryKey })).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })
})
