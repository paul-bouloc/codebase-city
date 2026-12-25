import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'
import { ToastProvider } from '../../ui/feedback/ToastProvider'
import { AnalysesPage } from './AnalysesPage'
import {
  type AdminAnalysis,
  ANALYSIS_STATES,
  analysesQuery,
  type AnalysesList as Page,
} from './analyses-api'

const NOW = new Date('2026-11-29T16:00:00Z')

function analysis(id: number, fields: Partial<AdminAnalysis> = {}): AdminAnalysis {
  return {
    id,
    repo: 'getsentry/sentry',
    sha: '5f1c0de9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3',
    launcher: 'ines-duarte',
    state: 'done',
    stage: null,
    failure: null,
    limit: null,
    cost: 2,
    charged: true,
    cancelledBy: null,
    retriedAs: null,
    queuedAt: new Date('2026-11-29T15:58:00Z'),
    startedAt: new Date('2026-11-29T15:58:05Z'),
    durationMs: 134_000,
    files: 15_212,
    ...fields,
  }
}

const FIRST = { states: ANALYSIS_STATES, period: '30d', user: '', repo: '', page: 1 } as const

function render(page: Page | null): string {
  const client = new QueryClient()
  if (page) {
    client.setQueryData(analysesQuery(FIRST).queryKey, page)
  }
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <MemoryRouter>
          <AnalysesPage now={NOW} timeZone="UTC" />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  )
}

describe('AnalysesPage', () => {
  it('starts on the states its address names', () => {
    const html = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <ToastProvider>
          <MemoryRouter initialEntries={['/admin/analyses?status=failed']}>
            <AnalysesPage now={NOW} timeZone="UTC" />
          </MemoryRouter>
        </ToastProvider>
      </QueryClientProvider>,
    )
    expect(html).toMatch(/aria-pressed="true"[^>]*>Failed</)
    expect(html).toMatch(/aria-pressed="false"[^>]*>Done</)
    expect(html).toContain('aria-label="Failed analyses"')
  })

  it('lists the analyses as the mockup does', () => {
    const html = render({
      total: 143,
      page: 1,
      pageSize: 25,
      analyses: [
        analysis(4, { state: 'building', stage: 'analyzing', cost: 1, durationMs: 41_000 }),
        analysis(3, {
          repo: 'torvalds/linux',
          state: 'failed',
          failure: 'archive_too_large',
          limit: 512 * 1024 * 1024,
          cost: 0,
        }),
        analysis(2, {
          state: 'queued',
          launcher: null,
          charged: false,
          cost: 1,
          durationMs: null,
          files: null,
        }),
        analysis(1, { queuedAt: new Date('2026-11-27T09:00:00Z') }),
      ],
    })
    expect(html).toContain('>Analyses</h1>')
    expect(html).toContain('Every analysis, newest first')
    expect(html).toContain('aria-label="Status"')
    for (const chip of ['Queued', 'Building', 'Done', 'Failed', 'Cancelled']) {
      expect(html).toMatch(new RegExp(`aria-pressed="true"[^>]*>${chip}<`))
    }
    expect(html).toContain('placeholder="User"')
    expect(html).toContain('placeholder="Repository"')
    expect(html).toContain('aria-label="Analyses"')
    for (const header of [
      'Repository',
      'Commit',
      'Started by',
      'Status',
      'Started',
      'Duration',
      'Files',
    ]) {
      expect(html).toContain(`>${header}<`)
    }
    expect(html).toContain('>5f1c0de<')
    // Each repository opens its analysis.
    expect(html).toContain('href="/admin/analyses/4"')
    expect(html).toContain('>15,212<')
    expect(html).toContain('3:58 PM')
    expect(html).toContain('Nov 27')
    expect(html).toContain('2:14')
    expect(html).toContain('0:41')
    expect(html).toContain('refunded')
    expect(html).toMatch(/>free<span/)
    expect(html).toContain('Archive too large · over 512 MB')
    expect(html).toContain('aria-label="Cancel getsentry/sentry 5f1c0de"')
    expect(html).toContain('aria-label="Retry torvalds/linux 5f1c0de"')
    expect(html).toContain('1–25 of 143 in the last 30 days')
    // What "free" means, for a screen reader too.
    expect(html).toContain('class="visually-hidden">. Retried by an administrator')
  })

  it('waits under the real header', () => {
    const html = render(null)
    expect(html).toContain('aria-busy="true"')
    expect(html).toContain('aria-label="Analyses"')
  })

  it('says when nothing ran in 30 days, and offers all time', () => {
    const html = render({ total: 0, page: 1, pageSize: 25, analyses: [] })
    expect(html).toContain('No analyses in the last 30 days')
    expect(html).toContain('All time')
  })
})
