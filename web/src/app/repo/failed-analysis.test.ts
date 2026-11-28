import { describe, expect, it } from 'vitest'
import {
  failedAnalysisState,
  failedToShow,
  forgetFailedAnalysis,
  readFailedAnalysis,
  withoutFailedAnalysis,
} from './failed-analysis'

describe('readFailedAnalysis', () => {
  it('reads the analysis a history row passed', () => {
    expect(readFailedAnalysis(failedAnalysisState(42))).toBe(42)
  })

  it('ignores any other state', () => {
    for (const state of [
      null,
      undefined,
      'failedAnalysis',
      {},
      { branchNote: { shown: 'main', pasted: null } },
      { failedAnalysis: '42' },
      { failedAnalysis: 0 },
      { failedAnalysis: -3 },
      { failedAnalysis: 1.5 },
    ]) {
      expect(readFailedAnalysis(state)).toBeNull()
    }
  })
})

describe('failedToShow', () => {
  it('waits for the description, and gives way to a build under way', () => {
    expect(failedToShow(4, false, null)).toBeNull()
    expect(failedToShow(4, true, 9)).toBeNull()
    expect(failedToShow(4, true, null)).toBe(4)
    expect(failedToShow(null, true, null)).toBeNull()
  })
})

describe('withoutFailedAnalysis', () => {
  it('drops the failed analysis and keeps the rest', () => {
    const note = { shown: 'main', pasted: null }
    expect(withoutFailedAnalysis({ failedAnalysis: 4, branchNote: note })).toEqual({
      branchNote: note,
    })
    expect(withoutFailedAnalysis({ failedAnalysis: 4 })).toBeNull()
    const other = { branchNote: note }
    expect(withoutFailedAnalysis(other)).toBe(other)
    expect(withoutFailedAnalysis(null)).toBeNull()
  })
})

describe('forgetFailedAnalysis', () => {
  function fakeHistory(state: unknown) {
    const written: unknown[] = []
    const history = {
      state,
      replaceState: (next: unknown) => written.push(next),
    } as unknown as History
    return { history, written }
  }

  it('rewrites the entry without the failed analysis', () => {
    const { history, written } = fakeHistory({ usr: { failedAnalysis: 4 }, key: 'k1', idx: 2 })
    forgetFailedAnalysis(history)
    expect(written).toEqual([{ usr: null, key: 'k1', idx: 2 }])
  })

  it('leaves any other entry alone', () => {
    for (const state of [null, { usr: null, key: 'k1', idx: 0 }, { key: 'k1' }]) {
      const { history, written } = fakeHistory(state)
      forgetFailedAnalysis(history)
      expect(written).toEqual([])
    }
  })
})
