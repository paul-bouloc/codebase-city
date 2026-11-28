import type { QueryClient } from '@tanstack/react-query'
import type { RepoAnswer } from '../repo/repo-request'
import { fetchRepo, repoQueryKey } from '../repo/repo-request'
import { fullName, type RepoName } from '../routes/repo-name'
import { readRepoInput } from './repo-input'
import { type FieldStatus, pausedStatus, submitOutcome } from './url-field-flow'

// The format is checked once typing pauses, never on each key.
export const PAUSE_MS = 400
// The branch note stays this long before the next page.
export const BRANCH_NOTE_MS = 1000
// A description GitHub gave is good for the server's cache time.
const DESCRIPTION_FRESH_MS = 60_000

export interface FieldDeps {
  queryClient: QueryClient
  show: (status: FieldStatus) => void
  navigate: (path: string) => void
  // Back to the field after a failed submit; `select` selects its text.
  focus: (select: boolean) => void
  describe?: (name: RepoName, signal: AbortSignal) => Promise<RepoAnswer>
}

/**
 * The home field's behaviour, apart from React: the pause before checking the format, the
 * submit that asks the server about the repository, the note before leaving.
 */
export class UrlFieldController {
  private timer: ReturnType<typeof setTimeout> | undefined
  private live = false

  constructor(private readonly deps: FieldDeps) {}

  change(text: string): void {
    if (text.trim() === '') {
      this.clear()
      return
    }
    this.deps.show({ kind: 'typing' })
    this.later(PAUSE_MS, () => this.deps.show(pausedStatus(text)))
  }

  clear(): void {
    clearTimeout(this.timer)
    this.deps.show({ kind: 'help' })
  }

  async submit(text: string): Promise<void> {
    clearTimeout(this.timer)
    const input = readRepoInput(text)
    if (!input) {
      this.deps.show({ kind: 'invalid' })
      this.deps.focus(false)
      return
    }
    this.deps.show({ kind: 'checking', repo: fullName(input.name) })
    const describe = this.deps.describe ?? fetchRepo
    let answer: RepoAnswer | 'failed'
    try {
      answer = await this.deps.queryClient.fetchQuery({
        queryKey: repoQueryKey(input.name),
        queryFn: ({ signal }) => describe(input.name, signal),
        staleTime: DESCRIPTION_FRESH_MS,
        retry: false,
        // Offline, fail at once and open the repository's page, rather than wait for the network.
        networkMode: 'always',
      })
    } catch {
      answer = 'failed'
    }
    if (!this.live) {
      return
    }
    const outcome = submitOutcome(input, answer)
    if (outcome.kind === 'not-found') {
      this.deps.show({ kind: 'not-found', repo: outcome.repo })
      this.deps.focus(true)
      return
    }
    if (outcome.branchNote === null) {
      this.deps.navigate(outcome.path)
      return
    }
    this.deps.show({ kind: 'branch', branch: outcome.branchNote })
    this.later(BRANCH_NOTE_MS, () => this.deps.navigate(outcome.path))
  }

  /** While the field is on the page; the returned call stops any answer or timer acting. */
  attach(): () => void {
    this.live = true
    return () => {
      this.live = false
      clearTimeout(this.timer)
    }
  }

  private later(ms: number, then: () => void): void {
    clearTimeout(this.timer)
    this.timer = setTimeout(then, ms)
  }
}
