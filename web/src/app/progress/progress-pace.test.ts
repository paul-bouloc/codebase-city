import { describe, expect, it } from 'vitest'
import type { Live, Photo } from './photo'
import { advance, type Pace, pacedView, placeOf, STEP_MIN_MS } from './progress-pace'
import { progressView } from './progress-view'

function photo(fields: Partial<Photo> = {}): Photo {
  return {
    repo: 'a/b',
    state: 'building',
    stage: 'analyzing',
    failure: null,
    limit: null,
    cancelledBy: null,
    position: null,
    queuedAt: new Date('2026-11-28T10:00:00Z'),
    startedAt: new Date('2026-11-28T10:00:01Z'),
    finishedAt: null,
    refunded: true,
    cost: 0,
    live: null,
    ...fields,
  }
}

const live: Live = {
  step: 'resolving',
  downloadedBytes: 2_000_000,
  totalBytes: 2_000_000,
  keptFiles: 120,
  skippedFiles: 30,
  parsedFiles: 120,
  filesToParse: 120,
  resolvedImports: 80,
  importsToResolve: 400,
  islands: null,
  githubResumesAt: null,
}

const queued = progressView(photo({ state: 'queued', stage: null, position: 1 }), null)
const resolving = progressView(photo({ live }), live)
const done = progressView(photo({ state: 'done', stage: 'storing' }), { ...live, islands: 4 })

describe('advance', () => {
  it('shows the first view at once', () => {
    expect(advance(null, resolving, 0)).toEqual({ place: placeOf(resolving), since: 0 })
  })

  it('goes one step at a time, each kept long enough', () => {
    let pace: Pace = advance(null, queued, 0)
    expect(pace.place).toBe(0)
    // The analysis jumps to Resolving at once: Downloading waits for Waiting in line's time.
    expect(advance(pace, resolving, STEP_MIN_MS - 1)).toBe(pace)
    const places: number[] = []
    for (let now = STEP_MIN_MS; places.length < 4; now += STEP_MIN_MS) {
      pace = advance(pace, resolving, now)
      places.push(pace.place)
    }
    expect(places).toEqual([1, 2, 3, 4])
    expect(advance(pace, resolving, 10 * STEP_MIN_MS)).toBe(pace)
  })

  it('moves on at once from a step seen long enough', () => {
    const pace = advance(null, queued, 0)
    expect(advance(pace, resolving, 5_000)).toEqual({ place: 1, since: 5_000 })
  })

  it('shows the end one place after the last step', () => {
    expect(placeOf(done)).toBe(7)
    const failed = progressView(
      photo({ state: 'failed', failure: 'too_many_files', limit: 50_000 }),
      null,
    )
    expect(placeOf(failed)).toBe(3)
  })

  it('shows a cancel at once', () => {
    const pace = advance(null, queued, 0)
    const cancelled = progressView(photo({ state: 'cancelled', stage: null }), null)
    const next = advance(pace, cancelled, 1)
    expect(pacedView(cancelled, null, next.place)).toBe(cancelled)
  })
})

describe('pacedView', () => {
  it('is the analysis’s own view once caught up', () => {
    expect(pacedView(done, live, 7)).toBe(done)
  })

  it('shows a step gone by under way, with the figures it ended with', () => {
    const reading = pacedView(done, { ...live, islands: 4 }, 2)
    expect(reading.step).toBe('reading')
    expect(reading.outcome).toBe('running')
    expect(reading.meta.reading).toBe(done.meta.reading)
    expect(reading.meta.parsing).toBeUndefined()
    expect(reading.stage).toBe('islands')
    const parsing = pacedView(done, live, 3)
    expect(parsing.bar).toEqual({ value: 120, max: 120, label: 'Files parsed' })
    expect(pacedView(done, live, 6).meta.building).toBe('Placing 120 buildings')
  })
})
