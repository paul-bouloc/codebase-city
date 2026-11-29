import { describe, expect, it } from 'vitest'
import { AdminNotFoundError, AdminResponseError } from './admin-api'
import {
  type AnalysesFilter,
  AnalysisGoneError,
  AnalysisMovedOnError,
  actOnAnalysis,
  analysesUrl,
  LauncherBlockedError,
  readAnalysesPage,
  readAnalysisActed,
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
