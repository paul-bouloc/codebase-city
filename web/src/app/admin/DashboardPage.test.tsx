import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'
import { DashboardPage } from './DashboardPage'
import { dashboardQuery, readDashboard } from './dashboard-api'
import { dashboardJson } from './dashboard-fixture'

function render(setUp: (client: QueryClient) => void = () => {}): string {
  const client = new QueryClient()
  setUp(client)
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <DashboardPage timeZone="Europe/Paris" />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const page = (fields: object = {}) =>
  render((client) => {
    client.setQueryData(dashboardQuery().queryKey, readDashboard(dashboardJson(fields)))
  })

describe('DashboardPage', () => {
  it('shows a calm day without a box for alerts', () => {
    const html = page()
    expect(html).toContain('Updated live · 5:12 PM')
    expect(html).not.toContain('aria-label="Alerts"')
    expect(html).toContain('Today · Thu, Oct 29')
    expect(html).toContain('max="200" value="143"')
    expect(html).toContain('5% of 125 ended')
    expect(html).toContain('site limit 200')
    expect(html).toContain('36% of the 5 GB volume')
    expect(html).toContain('href="/admin/analyses/4"')
    // The table waits to be asked for.
    expect(html).not.toContain('aria-label="Last 30 days"')
  })

  it('leads from each alert to where it is handled', () => {
    const html = page({
      alerts: {
        stuck: { by: 'waiting', id: 9, repo: 'a/b', since: '2026-10-29T16:00:00Z', forMs: 720_000 },
        failing: { failures: { tooLarge: 6, timeout: 0, github: 0, internal: 0 }, of: 50 },
        limitReachedAt: '2026-10-29T14:12:00Z',
      },
    })
    expect(html).toContain('aria-label="Alerts"')
    expect(html).toMatch(/href="\/admin\/analyses\/9"[^>]*>.*Open analysis/)
    expect(html).toMatch(/href="\/admin\/analyses\?status=failed"[^>]*>.*See failures/)
    expect(html).toMatch(/href="\/admin\/settings"[^>]*>.*Settings/)
  })

  it('has no gauge when the volume is unknown', () => {
    const html = page({
      storage: { databaseBytes: 9_000_000, volumeBytes: null, cities: 0, averageBytes: null },
    })
    expect(html).toContain('8.6 MB')
    expect(html).toContain('No cities stored yet')
    expect(html).not.toContain('volume')
  })

  it('waits, then says when nothing came', () => {
    expect(render()).toContain('aria-busy="true"')
    const failed = render((client) =>
      client
        .getQueryCache()
        .build(client, { queryKey: dashboardQuery().queryKey })
        .setState({ status: 'error', error: new Error('503') }),
    )
    expect(failed).toContain('The dashboard couldn’t be loaded.')
    expect(failed).toContain('Try again')
    expect(failed).not.toContain('aria-busy="true"')
  })

  it('keeps its numbers when a refresh fails, and says how old they are', () => {
    const html = render((client) => {
      const key = dashboardQuery().queryKey
      client.setQueryData(key, readDashboard(dashboardJson()))
      client
        .getQueryCache()
        .find({ queryKey: key })
        ?.setState({
          status: 'error',
          error: new Error('503'),
        })
    })
    expect(html).toContain('The dashboard couldn’t be refreshed.')
    expect(html).toContain('These numbers are from 5:12 PM.')
    expect(html).not.toContain('Updated live')
    expect(html).toContain('36% of the 5 GB volume')
  })
})
