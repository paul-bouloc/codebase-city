import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { MyAnalyses } from './MyAnalyses'
import { type HistoryEntry, type HistoryPage, historyQuery } from './my-analyses'

const LOGIN = 'lena-okafor'

function entry(
  id: number,
  repo: string,
  state: HistoryEntry['state'],
  cost: number,
  queuedAt: string,
): HistoryEntry {
  return { id, repo, state, cost, free: false, queuedAt: new Date(queuedAt) }
}

// The six rows of the mockup.
const MOCKUP: HistoryEntry[] = [
  entry(6, 'microsoft/vscode', 'building', 2, '2026-10-28T10:42:00Z'),
  entry(5, 'fastapi/fastapi', 'done', 1, '2026-10-27T18:15:00Z'),
  entry(4, 'kubernetes/kubernetes', 'failed', 0, '2026-10-26T09:03:00Z'),
  entry(
    3,
    'some-organisation-name/a-really-long-repository-name-for-testing',
    'done',
    1,
    '2026-10-21T14:30:00Z',
  ),
  entry(2, 'gin-gonic/gin', 'done', 1, '2026-10-14T11:58:00Z'),
  entry(1, 'django/django', 'cancelled', 0, '2026-10-12T16:47:00Z'),
]

function render(pages: HistoryPage[] | null): string {
  const client = new QueryClient()
  if (pages) {
    client.setQueryData(historyQuery(LOGIN).queryKey, {
      pages,
      pageParams: pages.map((_, i) => (i === 0 ? null : (pages[i - 1]?.next ?? null))),
    })
  }
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MyAnalyses login={LOGIN} onOpenFailed={() => {}} timeZone="UTC" />
    </QueryClientProvider>,
  )
}

/**
 * A history whose next page failed. (A failed first page is tried again on mount, so a static
 * render shows it loading: the browser checks cover it.)
 */
function renderFailedMore(shown: HistoryPage): string {
  const client = new QueryClient()
  const query = client.getQueryCache().build(client, { queryKey: ['account-analyses', LOGIN] })
  query.setState({
    status: 'error',
    error: new Error('503'),
    data: { pages: [shown], pageParams: [null] },
    fetchMeta: { fetchMore: { direction: 'forward' } },
  })
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MyAnalyses login={LOGIN} onOpenFailed={() => {}} timeZone="UTC" />
    </QueryClientProvider>,
  )
}

describe('MyAnalyses', () => {
  it('lists the analyses as a table of links', () => {
    const html = render([{ total: 6, usedThisMonth: 4, entries: MOCKUP, next: null }])
    expect(html).toContain('6 analyses · 4 used this month')
    expect(html).toContain('role="table"')
    expect(html.match(/role="row"/g)).toHaveLength(7)
    expect(html.match(/role="columnheader"/g)).toHaveLength(4)
    for (const label of ['Repository', 'Date', 'Status', 'Cost']) {
      expect(html).toContain(`>${label}</span>`)
    }
    expect(html).toContain('href="/microsoft/vscode"')
    expect(html).toContain('href="/kubernetes/kubernetes"')
    expect(html).not.toContain('failedAnalysis')
    expect(html).toContain('Oct 28, 2026 · 10:42 AM')
    expect(html).toContain('dateTime="2026-10-28T10:42:00.000Z"')
    expect(html).toContain(
      'title="some-organisation-name/a-really-long-repository-name-for-testing"',
    )
    expect(html).toContain('>2 analyses<')
    expect(html.match(/>Refunded</g)).toHaveLength(2)
    for (const status of ['Building', 'Done', 'Failed', 'Cancelled']) {
      expect(html).toContain(status)
    }
    expect(html).not.toContain('Show 10 more')
  })

  it('writes the owner apart from the name', () => {
    const html = render([
      { total: 1, usedThisMonth: 1, entries: [MOCKUP[1] as HistoryEntry], next: null },
    ])
    expect(html).toMatch(/<span class="[^"]*owner[^"]*">fastapi\/<\/span>fastapi<\/a>/)
  })

  it('offers ten more while some are left', () => {
    const first: HistoryEntry[] = Array.from({ length: 10 }, (_, i) =>
      entry(34 - i, 'gin-gonic/gin', 'done', 1, '2026-11-20T10:00:00Z'),
    )
    const html = render([{ total: 34, usedThisMonth: 9, entries: first, next: 25 }])
    expect(html).toContain('34 analyses · 9 used this month')
    expect(html).toContain('Showing 10 of 34')
    expect(html).toContain('Show 10 more')
  })

  it('says none yet, and how to build a city, for an empty history', () => {
    const html = render([{ total: 0, usedThisMonth: 0, entries: [], next: null }])
    expect(html).toContain('None yet')
    expect(html).toContain('No analyses yet')
    expect(html).toContain('Opening cities others built is free and isn’t listed.')
    expect(html).toContain('href="/"')
    expect(html).toContain('Build a city')
    expect(html).not.toContain('role="table"')
  })

  it('keeps the table’s header while it loads', () => {
    const html = render(null)
    expect(html).toContain('aria-busy="true"')
    expect(html).toContain('>Repository</span>')
    expect(html).toContain('Loading your analyses')
    expect(html).not.toContain('None yet')
  })

  it('keeps the rows shown when the next page fails, without Show 10 more', () => {
    const html = renderFailedMore({ total: 6, usedThisMonth: 4, entries: MOCKUP, next: 1 })
    expect(html.match(/role="row"/g)).toHaveLength(7)
    expect(html).toContain('We couldn’t load your analyses.')
    expect(html).toContain('Showing 6 of 6')
    expect(html).not.toContain('Show 10 more')
  })
})
