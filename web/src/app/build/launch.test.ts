import { describe, expect, it } from 'vitest'
import { launchAnalysis, readLaunch } from './launch'

const refused = (panel: unknown) => ({ kind: 'refused', panel })

describe('readLaunch', () => {
  it('follows a queued analysis', () => {
    expect(readLaunch(202, { analysisId: 3, state: 'queued', position: 2 }, 10)).toEqual({
      kind: 'queued',
    })
  })

  it('opens a city built meanwhile', () => {
    expect(readLaunch(200, { state: 'ready', repo: 'a/b', sha: 'x' }, 10)).toEqual({
      kind: 'ready',
    })
  })

  it('reads each refusal', () => {
    const until = '2026-11-28T15:00:00Z'
    expect(readLaunch(503, { code: 'maintenance', until }, 10)).toEqual(
      refused({ kind: 'maintenance', until: new Date(until) }),
    )
    expect(readLaunch(503, { code: 'maintenance', until: null }, 10)).toEqual(
      refused({ kind: 'maintenance', until: null }),
    )
    expect(readLaunch(401, { code: 'signed_out' }, 10)).toEqual(refused({ kind: 'expired' }))
    expect(readLaunch(403, { code: 'blocked' }, 10)).toEqual(refused({ kind: 'blocked' }))
    expect(readLaunch(404, { code: 'not_found' }, 10)).toEqual({ kind: 'not-found' })
    expect(readLaunch(422, { code: 'empty' }, 10)).toEqual(refused({ kind: 'empty' }))
    expect(readLaunch(503, { code: 'github_unavailable' }, 10)).toEqual(
      refused({ kind: 'github-down' }),
    )
    expect(readLaunch(429, { code: 'site_limit_reached' }, 10)).toEqual(
      refused({ kind: 'site-limit' }),
    )
  })

  it('says who builds what', () => {
    const startedAt = '2026-11-28T10:00:00Z'
    expect(readLaunch(409, { code: 'being_built', analysisId: 4, startedAt }, 10)).toEqual(
      refused({ kind: 'being-built', startedAt: new Date(startedAt) }),
    )
    expect(
      readLaunch(409, { code: 'already_building', repo: 'microsoft/vscode', stage: null }, 10),
    ).toEqual(refused({ kind: 'own-build', repo: 'microsoft/vscode', stage: null }))
    expect(
      readLaunch(409, { code: 'already_building', repo: 'a/b', stage: 'analyzing' }, 10),
    ).toEqual(refused({ kind: 'own-build', repo: 'a/b', stage: 'analyzing' }))
  })

  it('gives the used-up quota its limit', () => {
    const resetsAt = '2026-11-29T00:00:00Z'
    expect(readLaunch(429, { code: 'quota_exhausted', resetsAt }, 12)).toEqual(
      refused({
        kind: 'quota-exhausted',
        quota: { left: 0, limit: 12, resetsAt: new Date(resetsAt) },
      }),
    )
  })

  it('reads anything unexpected as a failure', () => {
    expect(readLaunch(500, { code: 'internal' }, 10)).toEqual(refused({ kind: 'failed' }))
    expect(readLaunch(502, null, 10)).toEqual(refused({ kind: 'failed' }))
    expect(readLaunch(200, { state: 'odd' }, 10)).toEqual(refused({ kind: 'failed' }))
    expect(readLaunch(409, { code: 'being_built', startedAt: 'never' }, 10)).toEqual(
      refused({ kind: 'failed' }),
    )
    expect(readLaunch(409, { code: 'already_building' }, 10)).toEqual(refused({ kind: 'failed' }))
  })
})

describe('launchAnalysis', () => {
  it('posts the repository as JSON', async () => {
    let sent: RequestInit | undefined
    const outcome = await launchAnalysis('pallets/flask', 10, async (url, init) => {
      expect(url).toBe('/api/analyses')
      sent = init
      return new Response(JSON.stringify({ analysisId: 1, state: 'queued', position: 1 }), {
        status: 202,
      })
    })
    expect(outcome).toEqual({ kind: 'queued' })
    expect(sent?.method).toBe('POST')
    expect(sent?.body).toBe('{"repo":"pallets/flask"}')
    expect(new Headers(sent?.headers).get('Content-Type')).toBe('application/json')
  })

  it('reads the network gone or a body that is not JSON as a failure', async () => {
    const offline = await launchAnalysis('a/b', 10, async () => {
      throw new TypeError('offline')
    })
    expect(offline).toEqual(refused({ kind: 'failed' }))
    const garbled = await launchAnalysis(
      'a/b',
      10,
      async () => new Response('<html>', { status: 502 }),
    )
    expect(garbled).toEqual(refused({ kind: 'failed' }))
  })
})
