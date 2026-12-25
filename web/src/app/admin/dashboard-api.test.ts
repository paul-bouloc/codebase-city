import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'
import { AdminNotFoundError, AdminResponseError } from './admin-api'
import { type Dashboard, dashboardQuery, REFRESH_EVERY, readDashboard } from './dashboard-api'
import { dashboardJson, daysJson } from './dashboard-fixture'

describe('readDashboard', () => {
  it('reads an answer, today being its last day', () => {
    const page = readDashboard(dashboardJson())
    expect(page.at).toEqual(new Date('2026-10-29T16:12:00Z'))
    expect(page.days).toHaveLength(30)
    expect(page.today).toBe(page.days[29])
    expect(page.today.units).toBe(143)
    expect(page.latest[0]?.repo).toBe('getsentry/sentry')
  })

  it('reads the alerts', () => {
    const failures = { tooLarge: 6, timeout: 0, github: 0, internal: 0 }
    const { alerts } = readDashboard(
      dashboardJson({
        alerts: {
          stuck: {
            by: 'silent',
            id: 7,
            repo: 'a/b',
            since: '2026-10-29T16:00:00Z',
            forMs: 720_000,
          },
          failing: { failures, of: 50 },
          limitReachedAt: '2026-10-29T15:12:00Z',
        },
      }),
    )
    expect(alerts).toEqual({
      stuck: {
        by: 'silent',
        id: 7,
        repo: 'a/b',
        since: new Date('2026-10-29T16:00:00Z'),
        forMs: 720_000,
      },
      failing: { failures, of: 50 },
      limitReachedAt: new Date('2026-10-29T15:12:00Z'),
    })
  })

  it('refuses anything else', () => {
    const wrong = [
      null,
      {},
      dashboardJson({ at: 'now' }),
      dashboardJson({ siteLimit: -1 }),
      dashboardJson({ days: [] }),
      dashboardJson({ days: [{ ...daysJson()[0], day: 'Oct 1' }] }),
      dashboardJson({ days: [{ ...daysJson()[0], failures: { tooLarge: 1 } }] }),
      dashboardJson({ line: { building: 0, queued: 0 } }),
      dashboardJson({ alerts: {} }),
      dashboardJson({ alerts: { stuck: { by: 'tired' }, failing: null, limitReachedAt: null } }),
      dashboardJson({ alerts: { stuck: null, failing: { of: 50 }, limitReachedAt: null } }),
      dashboardJson({ storage: null }),
      dashboardJson({ latest: [{}] }),
    ]
    for (const body of wrong) {
      expect(() => readDashboard(body), JSON.stringify(body)).toThrow(AdminResponseError)
    }
  })
})

describe('dashboardQuery', () => {
  const run = (response: Response) =>
    dashboardQuery(async () => response).queryFn?.({
      signal: new AbortController().signal,
    } as never)

  it('reads the route, and tells a refusal from a failure', async () => {
    await expect(run(Response.json(dashboardJson()))).resolves.toMatchObject({ siteLimit: 200 })
    await expect(run(new Response(null, { status: 404 }))).rejects.toThrow(AdminNotFoundError)
    await expect(run(new Response(null, { status: 503 }))).rejects.toThrow(AdminResponseError)
  })

  it('reads again by itself once it has something to show', () => {
    const client = new QueryClient()
    const { queryKey, refetchInterval } = dashboardQuery()
    const query = client.getQueryCache().build<unknown, Error, Dashboard>(client, { queryKey })
    const every = () =>
      typeof refetchInterval === 'function' ? refetchInterval(query as never) : refetchInterval
    query.setState({ status: 'error', error: new Error('503') })
    expect(every()).toBe(false)
    client.setQueryData(queryKey, readDashboard(dashboardJson()))
    expect(every()).toBe(REFRESH_EVERY)
    query.setState({ status: 'error', error: new Error('503') })
    expect(every()).toBe(REFRESH_EVERY)
  })
})
