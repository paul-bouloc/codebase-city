import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'
import { AdminNotFoundError, AdminResponseError } from './admin-api'
import {
  ANALYSIS_STATES,
  type AnalysesFilter,
  AnalysisGoneError,
  AnalysisMovedOnError,
  actOnAnalysis,
  analysesUrl,
  analysisDetailQuery,
  LauncherBlockedError,
  readAnalysesPage,
  readAnalysisActed,
  readAnalysisDetail,
  statesFrom,
  underWay,
} from './analyses-api'

const ANALYSIS = {
  id: 7,
  repo: 'getsentry/sentry',
  sha: '5f1c0de9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3',
  launcher: 'ines-duarte',
  state: 'failed',
  stage: null,
  failure: 'too_many_files',
  limit: 50_000,
  cost: 0,
  charged: true,
  cancelledBy: null,
  retriedAs: null,
  queuedAt: '2026-11-29T15:58:00Z',
  startedAt: '2026-11-29T15:58:05Z',
  durationMs: 41_000,
  files: null,
}

const DEFAULTS: AnalysesFilter = {
  states: ['queued', 'building', 'done', 'failed', 'cancelled'],
  period: '30d',
  user: '',
  repo: '',
  page: 1,
}

function answer(status: number, body: unknown = {}) {
  return async () => new Response(JSON.stringify(body), { status })
}

describe('readAnalysesPage', () => {
  it('reads analyses with their dates', () => {
    const page = readAnalysesPage({ total: 1, page: 1, pageSize: 25, analyses: [ANALYSIS] })
    const read = page.analyses[0]
    expect(read?.queuedAt).toEqual(new Date('2026-11-29T15:58:00Z'))
    expect(read?.limit).toBe(50_000)
    expect(read?.launcher).toBe('ines-duarte')
  })

  it('takes an analysis launched by a tool, not yet started', () => {
    const queued = {
      ...ANALYSIS,
      launcher: null,
      state: 'queued',
      startedAt: null,
      durationMs: null,
    }
    expect(
      readAnalysesPage({ total: 1, page: 1, pageSize: 25, analyses: [queued] }).analyses[0],
    ).toMatchObject({ launcher: null, startedAt: null, durationMs: null })
  })

  it('refuses what it does not expect', () => {
    for (const analysis of [
      { ...ANALYSIS, state: 'running' },
      { ...ANALYSIS, cancelledBy: 'robot' },
      { ...ANALYSIS, charged: 'yes' },
      { ...ANALYSIS, queuedAt: 'soon' },
    ]) {
      expect(() =>
        readAnalysesPage({ total: 1, page: 1, pageSize: 25, analyses: [analysis] }),
      ).toThrow(AdminResponseError)
    }
    expect(() => readAnalysesPage({ total: 1, page: 1, pageSize: 0, analyses: [] })).toThrow()
  })
})

describe('statesFrom', () => {
  it('reads the states an address names, and all of them otherwise', () => {
    expect(statesFrom('failed')).toEqual(['failed'])
    expect(statesFrom('failed,queued')).toEqual(['queued', 'failed'])
    for (const status of [null, '', 'running']) {
      expect(statesFrom(status)).toEqual(ANALYSIS_STATES)
    }
  })
})

describe('analysesUrl', () => {
  it('names only what differs from the defaults', () => {
    expect(analysesUrl(DEFAULTS)).toBe('/api/admin/analyses')
    expect(analysesUrl({ ...DEFAULTS, period: 'today' })).toBe('/api/admin/analyses?period=today')
    expect(
      analysesUrl({
        states: ['failed', 'queued'],
        period: '7d',
        user: ' ines ',
        repo: 'sentry',
        page: 2,
      }),
    ).toBe('/api/admin/analyses?status=queued%2Cfailed&period=7d&user=ines&repo=sentry&page=2')
    expect(analysesUrl({ ...DEFAULTS, states: [] })).toBe('/api/admin/analyses?status=')
  })
})

describe('underWay', () => {
  it('is true while a row shown waits or builds', () => {
    const page = (state: string) =>
      readAnalysesPage({ total: 1, page: 1, pageSize: 25, analyses: [{ ...ANALYSIS, state }] })
    expect(underWay(page('building'))).toBe(true)
    expect(underWay(page('queued'))).toBe(true)
    expect(underWay(page('done'))).toBe(false)
    expect(underWay(undefined)).toBe(false)
  })
})

describe('actOnAnalysis', () => {
  it('posts the action and reads what it did', async () => {
    const asked: [string, RequestInit | undefined][] = []
    const acted = await actOnAnalysis(7, 'retry', async (url, init) => {
      asked.push([url, init])
      return new Response(
        JSON.stringify({ outcome: 'queued', analysis: { ...ANALYSIS, id: 8, state: 'queued' } }),
      )
    })
    expect(asked[0]?.[0]).toBe('/api/admin/analyses/7/retry')
    expect(asked[0]?.[1]?.method).toBe('POST')
    expect(acted.outcome).toBe('queued')
    expect(acted.analysis?.id).toBe(8)
  })

  it('tells a city found stored, an analysis that moved on, and the admin’s 404 apart', async () => {
    expect(
      await actOnAnalysis(7, 'retry', answer(200, { outcome: 'stored', analysis: null })),
    ).toEqual({ outcome: 'stored', analysis: null })
    const movedOn = actOnAnalysis(
      7,
      'cancel',
      answer(409, { code: 'not_cancellable', analysis: { ...ANALYSIS, state: 'done' } }),
    )
    await expect(movedOn).rejects.toBeInstanceOf(AnalysisMovedOnError)
    await expect(
      actOnAnalysis(7, 'retry', answer(409, { code: 'launcher_blocked' })),
    ).rejects.toBeInstanceOf(LauncherBlockedError)
    await expect(
      actOnAnalysis(7, 'cancel', answer(404, { code: 'no_such_analysis' })),
    ).rejects.toBeInstanceOf(AnalysisGoneError)
    await expect(actOnAnalysis(7, 'cancel', answer(404, {}))).rejects.toBeInstanceOf(
      AdminNotFoundError,
    )
    await expect(actOnAnalysis(7, 'cancel', answer(500))).rejects.toBeInstanceOf(AdminResponseError)
  })

  it('refuses an outcome it does not know', () => {
    expect(() => readAnalysisActed({ outcome: 'teleported' })).toThrow(AdminResponseError)
  })
})

const REPORT = {
  limits: {
    archiveBytes: 536_870_912,
    unpackedBytes: 2_684_354_560,
    keptBytes: 419_430_400,
    keptFiles: 50_000,
  },
  steps: [
    { step: 'downloading', startMs: 0, endMs: 21_000 },
    { step: 'reading', startMs: 21_000, endMs: null },
  ],
  sizes: { archive: 39_845_888, unpacked: null, kept: null, city: null, stored: null },
  files: null,
  graph: null,
}

const DETAIL = {
  analysis: { ...ANALYSIS, files: 15_212 },
  finishedAt: '2026-11-29T15:58:46Z',
  queuedMs: 5_000,
  report: REPORT,
  cityStored: false,
}

describe('readAnalysisDetail', () => {
  it('reads the analysis, its dates and its report', () => {
    const detail = readAnalysisDetail(DETAIL)
    expect(detail.analysis.files).toBe(15_212)
    expect(detail.finishedAt).toEqual(new Date('2026-11-29T15:58:46Z'))
    expect(detail.queuedMs).toBe(5_000)
    expect(detail.report?.steps).toEqual([
      { step: 'downloading', startMs: 0, endMs: 21_000 },
      { step: 'reading', startMs: 21_000, endMs: null },
    ])
    expect(detail.report?.sizes.archive).toBe(39_845_888)
    expect(detail.report?.limits.keptFiles).toBe(50_000)
    expect(detail.report?.files).toBeNull()
  })

  it('takes an analysis without a report, not finished', () => {
    const detail = readAnalysisDetail({ ...DETAIL, report: null, finishedAt: null, queuedMs: null })
    expect(detail.report).toBeNull()
    expect(detail.finishedAt).toBeNull()
  })

  it('reads the counters once measured', () => {
    const files = {
      kept: 5,
      read: 3,
      parsed: 2,
      generated: 1,
      tooLarge: 1,
      notAnalyzed: 2,
      vendored: 3,
      minified: 2,
      binary: 1,
      deep: 4,
    }
    const graph = {
      imports: 10,
      resolved: 9,
      external: 1,
      cycles: 1,
      cycleFiles: 3,
      upward: 2,
      isolated: 4,
      islands: 6,
      layers: 5,
    }
    const detail = readAnalysisDetail({ ...DETAIL, report: { ...REPORT, files, graph } })
    expect(detail.report?.files).toEqual(files)
    expect(detail.report?.graph).toEqual(graph)
  })

  it('refuses what it does not expect', () => {
    for (const body of [
      { ...DETAIL, cityStored: 'no' },
      { ...DETAIL, finishedAt: 'soon' },
      { ...DETAIL, report: { ...REPORT, steps: [{ step: 'dreaming', startMs: 0, endMs: null }] } },
      { ...DETAIL, report: { ...REPORT, steps: [{ step: 'reading', startMs: -1, endMs: null }] } },
      { ...DETAIL, report: { ...REPORT, sizes: { archive: 'big' } } },
      { ...DETAIL, report: { ...REPORT, files: { kept: 1 } } },
      { ...DETAIL, report: { ...REPORT, limits: null } },
    ]) {
      expect(() => readAnalysisDetail(body)).toThrow(AdminResponseError)
    }
  })
})

describe('analysisDetailQuery', () => {
  it('asks the analysis by its id', async () => {
    const asked: string[] = []
    const detail = await new QueryClient().fetchQuery(
      analysisDetailQuery(7, async (url) => {
        asked.push(String(url))
        return new Response(JSON.stringify(DETAIL))
      }),
    )
    expect(asked).toEqual(['/api/admin/analyses/7'])
    expect(detail.analysis.id).toBe(7)
  })

  it('tells an unknown analysis from a hidden admin', async () => {
    const fetchOf = (status: number, body: unknown) =>
      new QueryClient().fetchQuery(analysisDetailQuery(7, answer(status, body)))
    await expect(fetchOf(404, { code: 'no_such_analysis' })).rejects.toThrow(AnalysisGoneError)
    await expect(fetchOf(404, {})).rejects.toThrow(AdminNotFoundError)
    await expect(fetchOf(500, {})).rejects.toThrow(AdminResponseError)
  })
})
