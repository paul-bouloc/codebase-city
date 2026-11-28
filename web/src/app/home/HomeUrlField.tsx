import { useQueryClient } from '@tanstack/react-query'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { UrlField } from '../../ui/actions/UrlField'
import { fetchRepo, type RepoAnswer, repoQueryKey } from '../repo/repo-request'
import { readRepoInput } from './repo-input'
import { type FieldStatus, fieldState, pausedStatus, submitOutcome } from './url-field-flow'

const TEXT = {
  submit: 'Build the city',
  submitting: 'Submitting…',
  help: (
    <>
      Paste a URL or type <code>owner/repo</code>.
    </>
  ),
  invalid: (
    <>
      Paste a GitHub repository, like <code>owner/repo</code>.
    </>
  ),
  checking: (repo: string) => (
    <>
      Checking <code>{repo}</code> on GitHub…
    </>
  ),
  notFound: (repo: string) => (
    <>
      We couldn’t find a public repository at <code>{repo}</code>.
    </>
  ),
  branch: (branch: string) => (
    <>
      Only the default branch is supported for now. Showing <code>{branch}</code>.
    </>
  ),
}

// The format is checked once typing pauses, never on each key.
const PAUSE_MS = 400
// The branch note stays this long before the next page.
const BRANCH_NOTE_MS = 1000
// A description GitHub gave is good for the server's cache time.
const DESCRIPTION_FRESH_MS = 60_000

function message(status: FieldStatus): ReactNode {
  switch (status.kind) {
    case 'help':
    case 'typing':
      return TEXT.help
    case 'invalid':
      return TEXT.invalid
    case 'checking':
      return TEXT.checking(status.repo)
    case 'not-found':
      return TEXT.notFound(status.repo)
    case 'branch':
      return TEXT.branch(status.branch)
  }
}

/** The hero's field: checks the format, asks the server about the repository, then goes there. */
export function HomeUrlField() {
  const [value, setValue] = useState('')
  const [status, setStatus] = useState<FieldStatus>({ kind: 'help' })
  const inputRef = useRef<HTMLInputElement>(null)
  const timer = useRef<number | undefined>(undefined)
  const mounted = useRef(true)
  const queryClient = useQueryClient()
  const navigate = useNavigate()

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      window.clearTimeout(timer.current)
    }
  }, [])

  const later = (ms: number, then: () => void) => {
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(then, ms)
  }

  const handleChange = (next: string) => {
    setValue(next)
    if (next.trim() === '') {
      window.clearTimeout(timer.current)
      setStatus({ kind: 'help' })
      return
    }
    setStatus({ kind: 'typing' })
    later(PAUSE_MS, () => setStatus(pausedStatus(next)))
  }

  const handleClear = () => {
    window.clearTimeout(timer.current)
    setValue('')
    setStatus({ kind: 'help' })
  }

  const handleSubmit = async () => {
    window.clearTimeout(timer.current)
    const input = readRepoInput(value)
    if (!input) {
      setStatus({ kind: 'invalid' })
      inputRef.current?.focus()
      return
    }
    const repo = `${input.name.owner}/${input.name.repo}`
    setStatus({ kind: 'checking', repo })
    let answer: RepoAnswer | 'failed'
    try {
      answer = await queryClient.fetchQuery({
        queryKey: repoQueryKey(input.name),
        queryFn: ({ signal }) => fetchRepo(input.name, signal),
        staleTime: DESCRIPTION_FRESH_MS,
        retry: false,
      })
    } catch {
      answer = 'failed'
    }
    if (!mounted.current) {
      return
    }
    const outcome = submitOutcome(input, answer)
    if (outcome.kind === 'not-found') {
      setStatus({ kind: 'not-found', repo: outcome.repo })
      inputRef.current?.focus()
      inputRef.current?.select()
      return
    }
    if (outcome.branchNote === null) {
      navigate(outcome.path)
      return
    }
    setStatus({ kind: 'branch', branch: outcome.branchNote })
    later(BRANCH_NOTE_MS, () => navigate(outcome.path))
  }

  return (
    <UrlField
      size="lg"
      state={fieldState(status)}
      value={value}
      onChange={handleChange}
      onClear={handleClear}
      onSubmit={() => void handleSubmit()}
      message={message(status)}
      submitLabel={TEXT.submit}
      submittingLabel={TEXT.submitting}
      inputRef={inputRef}
    />
  )
}
