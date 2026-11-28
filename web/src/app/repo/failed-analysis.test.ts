import { describe, expect, it } from 'vitest'
import { failedAnalysisState, readFailedAnalysis } from './failed-analysis'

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
