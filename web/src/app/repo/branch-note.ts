/**
 * A link to another branch than the default one, pasted on the home page: the repository's page
 * says which branch it shows instead. Passed in the navigation's state, never in the address.
 */
export interface BranchNote {
  // The default branch, the only one built.
  shown: string
  // The branch the pasted link pointed to.
  pasted: string
}

/** The note in a navigation's state, if one was passed. */
export function readBranchNote(state: unknown): BranchNote | null {
  if (typeof state !== 'object' || state === null || !('branchNote' in state)) {
    return null
  }
  const note: unknown = state.branchNote
  if (typeof note !== 'object' || note === null) {
    return null
  }
  const { shown, pasted } = note as Record<string, unknown>
  return typeof shown === 'string' && typeof pasted === 'string' ? { shown, pasted } : null
}

/** The navigation's state that carries `note`. */
export function branchNoteState(note: BranchNote): { branchNote: BranchNote } {
  return { branchNote: note }
}
