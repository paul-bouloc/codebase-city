import type { UrlFieldState } from '../../ui/actions/UrlField'
import type { BranchNote } from '../repo/branch-note'
import type { RepoAnswer } from '../repo/repo-request'
import { fullName } from '../routes/repo-name'
import { type RepoInput, readRepoInput } from './repo-input'

/** What the home page's field says under it. */
export type FieldStatus =
  | { kind: 'help' }
  | { kind: 'typing' }
  | { kind: 'invalid' }
  | { kind: 'checking'; repo: string }
  | { kind: 'not-found'; repo: string }
  | { kind: 'branch'; branch: string }

/** The field 400 ms after the last key: only the format is checked, never GitHub. */
export function pausedStatus(text: string): FieldStatus {
  return text.trim() === '' || readRepoInput(text) ? { kind: 'help' } : { kind: 'invalid' }
}

/** Where a submit leads, once the server has described the repository, or failed to. */
export type SubmitOutcome =
  | { kind: 'open'; path: string; branchNote: BranchNote | null }
  | { kind: 'not-found'; repo: string }

export function submitOutcome(input: RepoInput, answer: RepoAnswer | 'failed'): SubmitOutcome {
  const typed = fullName(input.name)
  if (answer === 'failed') {
    // GitHub down or the network gone: the repository's page reads its city without GitHub.
    return { kind: 'open', path: `/${typed}`, branchNote: null }
  }
  if (answer.kind === 'not-found') {
    return { kind: 'not-found', repo: typed }
  }
  const { repo, defaultBranch } = answer.repo
  const pasted = input.branch
  const branchNote =
    pasted !== null && !onBranch(pasted, defaultBranch)
      ? { shown: defaultBranch, pasted: pasted.includes('/') ? null : pasted }
      : null
  return { kind: 'open', path: `/${repo}`, branchNote }
}

// `release/v2/src/app.ts` is on `release/v2`; `release` alone, or `main-old`, is not on `main`.
function onBranch(ref: string, branch: string): boolean {
  return ref === branch || ref.startsWith(`${branch}/`)
}

const LOOKS: Record<FieldStatus['kind'], UrlFieldState> = {
  help: 'empty',
  typing: 'typing',
  invalid: 'invalid',
  checking: 'submitting',
  'not-found': 'not-found',
  branch: 'branch',
}

export function fieldState(status: FieldStatus): UrlFieldState {
  return LOOKS[status.kind]
}
