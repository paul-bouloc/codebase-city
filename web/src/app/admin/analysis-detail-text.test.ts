import { describe, expect, it } from 'vitest'
import type { AdminAnalysis, AnalysisDetail, AnalysisReport } from './analyses-api'
import {
  byteSize,
  costPhrase,
  factsLine,
  fileFigures,
  graphFigures,
  hasTimeline,
  measuredAnything,
  sizeFigures,
  timelineOf,
} from './analysis-detail-text'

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

function detail(analysis: Partial<AdminAnalysis> = {}, report: AnalysisReport | null = REPORT) {
  return {
    analysis: { ...ANALYSIS, ...analysis },
    finishedAt: new Date('2026-11-29T10:45:43Z'),
    queuedMs: 72_000,
    report,
    cityStored: true,
  } satisfies AnalysisDetail
}

describe('byteSize', () => {
  it('reads as the limits do, in powers of 1,024', () => {
    expect(byteSize(512)).toBe('512 B')
    expect(byteSize(740 * 1024)).toBe('740 KB')
    expect(byteSize(2.1 * MIB)).toBe('2.1 MB')
    expect(byteSize(38 * MIB)).toBe('38 MB')
    expect(byteSize(2560 * MIB)).toBe('2.5 GB')
  })
})

describe('timelineOf', () => {
  it('places each step of a done run on one axis, with what it measured', () => {
    const timeline = timelineOf(detail(), 151_000, 72_000)
    expect(timeline.total).toBe(151)
    expect(timeline.queue).toMatchObject({ label: 'Queued', seconds: 72 })
    expect(
      timeline.steps.map((step) => [step.label, step.state, step.start, step.duration]),
    ).toEqual([
      ['Downloading', 'done', 0, 21],
      ['Reading files', 'done', 21, 9],
      ['Parsing', 'done', 30, 68],
      ['Resolving imports', 'done', 98, 24],
      ['Mapping the architecture', 'done', 122, 11],
      ['Building the city', 'done', 133, 18],
    ])
    expect(timeline.steps.map((step) => step.detail)).toEqual([
      '38 MB archive',
      '15,212 kept · 1,804 skipped',
      '13,015 files',
      '45,546 imports · 92% resolved',
      '6 islands · 5 layers',
      'city 2.1 MB · 740 KB stored',
    ])
  })

  it('paints the step a failure stopped red, with its cause, and leaves the rest hollow', () => {
    const report: AnalysisReport = {
      ...REPORT,
      steps: [{ step: 'downloading', startMs: 0, endMs: null }],
      sizes: { archive: null, unpacked: null, kept: null, city: null, stored: null },
      files: null,
      graph: null,
    }
    const failed = detail(
      { state: 'failed', failure: 'archive_too_large', limit: 512 * MIB, durationMs: 9_000 },
      report,
    )
    const timeline = timelineOf(failed, 9_000, 72_000)
    expect(timeline.steps[0]).toMatchObject({
      state: 'failed',
      start: 0,
      duration: 9,
      detail: 'Archive too large · over 512 MB',
    })
    expect(timeline.steps.slice(1).every((step) => step.state === 'upcoming')).toBe(true)
    expect(timeline.steps[1]?.start).toBeUndefined()
  })

  it('grows the step under way to the time so far', () => {
    const report = { ...REPORT, steps: REPORT.steps.slice(0, 3) }
    const building = detail(
      { state: 'building' },
      {
        ...report,
        steps: [...report.steps.slice(0, 2), { step: 'parsing', startMs: 30_000, endMs: null }],
      },
    )
    const parsing = timelineOf(building, 40_000, 72_000).steps[2]
    expect(parsing).toMatchObject({ state: 'current', start: 30, duration: 10 })
    expect(parsing?.detail).toBeUndefined()
  })

  it('says who cancelled at the step a cancel stopped', () => {
    const cancelled = detail(
      { state: 'cancelled', cancelledBy: 'admin' },
      {
        ...REPORT,
        steps: [{ step: 'downloading', startMs: 0, endMs: null }],
      },
    )
    expect(timelineOf(cancelled, 5_000, 0).steps[0]).toMatchObject({
      state: 'cancelled',
      detail: 'Cancelled by an administrator',
    })
  })

  it('shows only the line while queued, even with the report of a run cut short', () => {
    const queued = detail({ state: 'queued', startedAt: null, durationMs: null })
    const timeline = timelineOf(queued, 0, 30_000)
    expect(timeline.queue.seconds).toBe(30)
    expect(timeline.steps.every((step) => step.state === 'upcoming')).toBe(true)
  })
})

describe('factsLine', () => {
  const now = new Date('2026-11-29T16:00:00Z')

  it('says who, when, how long and what it cost', () => {
    expect(factsLine(detail(), 151_000, 72_000, now, 'UTC')).toBe(
      'Started by lena-okafor · Today 10:42 AM · finished 10:45 AM · 2:31 of work after 1:12 in line · cost 2 analyses (large repository)',
    )
  })

  it('counts the time so far while it waits or builds', () => {
    const queued = detail({ state: 'queued', launcher: null, startedAt: null, cost: 1 })
    expect(factsLine({ ...queued, finishedAt: null }, 0, 30_000, now, 'UTC')).toBe(
      'Today 10:42 AM · 30 s in line so far · 1 analysis reserved',
    )
    const building = { ...detail({ state: 'building', cost: 1 }), finishedAt: null }
    expect(factsLine(building, 40_000, 72_000, now, 'UTC')).toBe(
      'Started by lena-okafor · Today 10:42 AM · 40 s of work so far after 1:12 in line · 1 analysis reserved',
    )
  })
})

describe('cancelled in line', () => {
  const cancelled = {
    ...detail(
      { state: 'cancelled', cancelledBy: 'admin', startedAt: null, durationMs: null, cost: 0 },
      null,
    ),
    queuedMs: 180_000,
  }

  it('shows the time in line, and no work', () => {
    expect(hasTimeline(cancelled)).toBe(true)
    expect(factsLine(cancelled, 0, 180_000, new Date('2026-11-29T16:00:00Z'), 'UTC')).toBe(
      'Started by lena-okafor · Today 10:42 AM · ended 10:45 AM · 3:00 in line · refunded',
    )
    const timeline = timelineOf(cancelled, 0, 180_000)
    expect(timeline.queue.seconds).toBe(180)
    expect(timeline.steps.every((step) => step.state === 'upcoming')).toBe(true)
  })

  it('is told apart from an analysis run before reports were kept', () => {
    expect(hasTimeline(detail({}, null))).toBe(false)
    expect(hasTimeline(detail({ state: 'cancelled' }, null))).toBe(false)
  })
})

describe('costPhrase', () => {
  it('reads as the list does', () => {
    expect(costPhrase({ ...ANALYSIS, cost: 1 })).toBe('cost 1 analysis')
    expect(costPhrase({ ...ANALYSIS, state: 'failed', cost: 0 })).toBe('refunded')
    expect(costPhrase({ ...ANALYSIS, launcher: null, cost: 0 })).toBe('no cost')
    expect(costPhrase({ ...ANALYSIS, charged: false })).toBe(
      'free for lena-okafor, 2 analyses for the site’s cap',
    )
  })
})

describe('the cards', () => {
  it('reads each size against its limit', () => {
    expect(sizeFigures(REPORT).map((figure) => `${figure.label} ${figure.value}`)).toEqual([
      'Archive 38 MB of 512 MB',
      'Unpacked 412 MB of 2.5 GB',
      'Kept source 96 MB of 400 MB',
      'City 2.1 MB',
      'Stored city 740 KB',
    ])
  })

  it('says what became of the files, generated ones kept', () => {
    expect(fileFigures(REPORT).map((figure) => `${figure.label} ${figure.value}`)).toEqual([
      'Kept 15,212',
      'Read 14,100 of 50,000',
      'of which generated 2,100',
      'Too large to read 14',
      'Not analyzed (language) 197',
      'Skipped · vendored 1,650',
      'Skipped · minified 14',
      'Skipped · binary 140',
      'Skipped · too deep 0',
    ])
  })

  it('counts the imports and cycles', () => {
    expect(graphFigures(REPORT).map((figure) => `${figure.label} ${figure.value}`)).toEqual([
      'Imports found 45,546',
      'Resolved to a file 41,903 · 92%',
      'External 2,120',
      'Cycles 14 · 212 files',
      'Upward imports 41',
      'Files with no imports 312',
    ])
  })

  it('marks what a run stopped short of measuring', () => {
    const early: AnalysisReport = {
      ...REPORT,
      sizes: { archive: null, unpacked: null, kept: null, city: null, stored: null },
      files: null,
      graph: null,
    }
    expect(measuredAnything(early)).toBe(false)
    expect(measuredAnything({ ...early, sizes: { ...early.sizes, archive: 1 } })).toBe(true)
    expect(measuredAnything(REPORT)).toBe(true)
    expect(sizeFigures(early)[0]?.value).toBe('—')
    expect(fileFigures(early).every((figure) => figure.value === '—')).toBe(true)
    expect(graphFigures(early).every((figure) => figure.value === '—')).toBe(true)
  })
})
