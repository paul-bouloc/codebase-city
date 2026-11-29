import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter, Route, Routes } from 'react-router'
import { describe, expect, it } from 'vitest'
import { ToastProvider } from '../../ui/feedback/ToastProvider'
import { AnalysisPage } from './AnalysisPage'
import {
  type AdminAnalysis,
  type AnalysisDetail,
  AnalysisGoneError,
  type AnalysisReport,
  analysisDetailQuery,
} from './analyses-api'

const NOW = new Date('2026-11-29T16:00:00Z')
const MIB = 1024 * 1024

const ANALYSIS: AdminAnalysis = {
  id: 8,
  repo: 'microsoft/vscode',
  sha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
  launcher: 'lena-okafor',
  state: 'done',
  stage: null,
  failure: null,
  limit: null,
  cost: 2,
  charged: true,
  cancelledBy: null,
  retriedAs: null,
  queuedAt: new Date('2026-11-29T10:42:00Z'),
  startedAt: new Date('2026-11-29T10:43:12Z'),
  durationMs: 151_000,
  files: 15_212,
}

const REPORT: AnalysisReport = {
  limits: {
    archiveBytes: 512 * MIB,
    unpackedBytes: 2560 * MIB,
    keptBytes: 400 * MIB,
    keptFiles: 50_000,
  },
  steps: [
    { step: 'downloading', startMs: 0, endMs: 21_000 },
    { step: 'reading', startMs: 21_000, endMs: 30_000 },
    { step: 'parsing', startMs: 30_000, endMs: 98_000 },
    { step: 'resolving', startMs: 98_000, endMs: 122_000 },
    { step: 'mapping', startMs: 122_000, endMs: 133_000 },
    { step: 'building', startMs: 133_000, endMs: 151_000 },
  ],
  sizes: {
    archive: 38 * MIB,
    unpacked: 412 * MIB,
    kept: 96 * MIB,
    city: 2.1 * MIB,
    stored: 740 * 1024,
  },
  files: {
    kept: 15_212,
    read: 14_100,
    parsed: 13_015,
    generated: 2_100,
    tooLarge: 14,
    notAnalyzed: 197,
    vendored: 1_650,
    minified: 14,
    binary: 140,
    deep: 0,
  },
  graph: {
    imports: 45_546,
    resolved: 41_903,
    external: 2_120,
    cycles: 14,
    cycleFiles: 212,
    upward: 41,
    isolated: 312,
    islands: 6,
    layers: 5,
  },
}

const DONE: AnalysisDetail = {
  analysis: ANALYSIS,
  finishedAt: new Date('2026-11-29T10:45:43Z'),
  queuedMs: 72_000,
  report: REPORT,
  cityStored: true,
}

function render(detail: AnalysisDetail | 'unknown' | 'failed' | null, path = '/admin/analyses/8') {
  const client = new QueryClient()
  const key = analysisDetailQuery(8).queryKey
  if (detail === 'unknown' || detail === 'failed') {
    client
      .getQueryCache()
      .build(client, { queryKey: key })
      .setState({
        status: 'error',
        error: detail === 'unknown' ? new AnalysisGoneError('gone') : new Error('down'),
      })
  } else if (detail) {
    client.setQueryData(key, detail)
  }
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/admin/analyses/:id" element={<AnalysisPage now={NOW} timeZone="UTC" />} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  )
}

describe('AnalysisPage', () => {
  it('shows where the time went and what the run measured', () => {
    const html = render(DONE)
    expect(html).toContain('href="/admin/analyses"')
    expect(html).toContain('microsoft/vscode · a1b2c3d')
    expect(html).toContain('Analysis 8</h1>')
    expect(html).toContain('Steps, sizes and counters for one run')
    expect(html).toContain('title="a1b2c3d4e5f60718293a4b5c6d7e8f9012345678"')
    expect(html).toContain(
      'Started by lena-okafor · Today 10:42 AM · finished 10:45 AM · 2:31 of work after 1:12 in line · cost 2 analyses (large repository)',
    )
    expect(html).toContain('href="/microsoft/vscode/at/a1b2c3d4e5f60718293a4b5c6d7e8f9012345678"')
    expect(html).toContain('Open the city')
    // No retry of a city built: that is a rebuild, in Cities.
    expect(html).not.toContain('Retry')
    expect(html).not.toContain('>Cancel<')
    expect(html).toContain('aria-label="Steps"')
    expect(html).toContain('Mapping the architecture')
    expect(html).toContain('45,546 imports · 92% resolved')
    expect(html).toContain('waited in line')
    expect(html).toContain('to the end (2:31)')
    expect(html).toContain('>Sizes</h2>')
    expect(html).toContain('38 MB of 512 MB')
    expect(html).toContain('>Files</h2>')
    expect(html).toContain('14,100 of 50,000')
    expect(html).toContain('>Graph</h2>')
    expect(html).toContain('14 · 212 files')
  })

  it('offers a retry after a failure, and paints the step it stopped at', () => {
    const html = render({
      ...DONE,
      analysis: {
        ...ANALYSIS,
        state: 'failed',
        failure: 'archive_too_large',
        limit: 512 * MIB,
        cost: 0,
        durationMs: 9_000,
      },
      report: {
        ...REPORT,
        steps: [{ step: 'downloading', startMs: 0, endMs: null }],
        sizes: { archive: null, unpacked: null, kept: null, city: null, stored: null },
        files: null,
        graph: null,
      },
      cityStored: false,
    })
    expect(html).toContain('aria-label="Retry the analysis of microsoft/vscode"')
    expect(html).not.toContain('Open the city')
    expect(html).toContain('Archive too large · over 512 MB')
    expect(html).toContain('ended 10:45 AM')
    expect(html).toContain('refunded')
    expect(html).toContain(', failed</span>')
    // Stopped before measuring anything: no cards of dashes.
    expect(html).not.toContain('>Sizes</h2>')
    expect(html).toContain(', not started</span>')
  })

  it('leads from a failure retried to its retry', () => {
    const html = render({
      ...DONE,
      analysis: { ...ANALYSIS, state: 'failed', failure: 'interrupted', cost: 0, retriedAs: 9 },
      cityStored: false,
    })
    expect(html).toContain('href="/admin/analyses/9"')
    expect(html).toContain('retried as #9')
    expect(html).not.toContain('aria-label="Retry')
  })

  it('offers to cancel while it builds', () => {
    const html = render({
      ...DONE,
      analysis: { ...ANALYSIS, state: 'building', stage: 'analyzing', cost: 1, durationMs: 40_000 },
      finishedAt: null,
      report: {
        ...REPORT,
        steps: [...REPORT.steps.slice(0, 2), { step: 'parsing', startMs: 30_000, endMs: null }],
        graph: null,
      },
      cityStored: false,
    })
    expect(html).toContain('aria-label="Cancel the analysis of microsoft/vscode"')
    expect(html).toContain(', in progress</span>')
    expect(html).toContain('of work so far')
  })

  it('counts the time in line from the server, while it waits', () => {
    const html = render({
      ...DONE,
      analysis: { ...ANALYSIS, state: 'queued', startedAt: null, durationMs: null, cost: 1 },
      finishedAt: null,
      queuedMs: 30_000,
      // Left by a run cut short, before the server dropped it.
      report: REPORT,
      cityStored: false,
    })
    expect(html).not.toContain('>Sizes</h2>')
    expect(html).not.toContain('45,546 imports')
    expect(html).toContain('30 s in line so far')
    expect(html).toContain('aria-label="Cancel the analysis of microsoft/vscode"')
    expect(html).not.toContain('Steps weren’t recorded')
  })

  it('says when the steps were never recorded', () => {
    const html = render({ ...DONE, report: null })
    expect(html).toContain('Steps weren’t recorded for this analysis.')
    expect(html).not.toContain('>Sizes</h2>')
  })

  it('names an analysis that does not exist', () => {
    for (const html of [render('unknown'), render(null, '/admin/analyses/abc')]) {
      expect(html).toContain('This analysis doesn’t exist.')
      expect(html).toContain('Back to analyses')
    }
    // What the address says is not echoed when it is no id.
    const malformed = render(null, '/admin/analyses/abc')
    expect(malformed).toContain('>Analysis</h1>')
    expect(malformed).not.toContain('abc')
  })

  it('offers to try again', () => {
    const html = render('failed')
    expect(html).toContain('This analysis couldn’t be loaded.')
    expect(html).toContain('Try again')
  })

  it('waits', () => {
    expect(render(null)).toContain('aria-busy="true"')
  })
})
