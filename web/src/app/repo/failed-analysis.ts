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

/**
 * The failed analysis to show: the one in the state, once the description is read and says no
 * other build is under way. Before that, a build started since would flash its old failure.
 */
export function failedToShow(
  fromState: number | null,
  described: boolean,
  underWay: number | null,
): number | null {
  return described && underWay === null ? fromState : null
}

/** A navigation's state without its failed analysis, the rest (a branch note) kept. */
export function withoutFailedAnalysis(state: unknown): unknown {
  if (typeof state !== 'object' || state === null || !('failedAnalysis' in state)) {
    return state
  }
  const { failedAnalysis: _, ...rest } = state as Record<string, unknown>
  return Object.keys(rest).length > 0 ? rest : null
}

/**
 * Once another build starts, a reload or Back must not show the old failure again. The browser's
 * entry is rewritten behind the router (its `usr` field holds the state): through the router, a
 * new location would move the focus to the page's heading.
 */
export function forgetFailedAnalysis(history: History = window.history) {
  const entry: unknown = history.state
  if (typeof entry !== 'object' || entry === null || !('usr' in entry)) {
    return
  }
  const usr = withoutFailedAnalysis(entry.usr)
  if (usr !== entry.usr) {
    history.replaceState({ ...entry, usr }, '')
  }
}
