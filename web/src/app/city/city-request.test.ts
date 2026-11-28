import { describe, expect, it } from 'vitest'
import sample from '../../data/generated/sample-result.json'
import { fetchCity } from './city-request'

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
