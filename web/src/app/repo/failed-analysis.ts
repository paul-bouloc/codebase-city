/**
 * A failed analysis opened from the account's history: the repository's page shows how it ended
 * rather than the Build panel. Passed in the navigation's state, never in the address: a shared
 * link has no business showing someone's failure.
 */
export interface FailedAnalysisState {
  failedAnalysis: number
}

/** The failed analysis in a navigation's state, if one was passed. */
export function readFailedAnalysis(state: unknown): number | null {
  if (typeof state !== 'object' || state === null || !('failedAnalysis' in state)) {
    return null
  }
  const id: unknown = state.failedAnalysis
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? id : null
}

/** The navigation's state that opens the failed analysis `id`. */
export function failedAnalysisState(id: number): FailedAnalysisState {
  return { failedAnalysis: id }
}
