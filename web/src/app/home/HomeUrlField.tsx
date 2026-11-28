import { useQueryClient } from '@tanstack/react-query'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { UrlField, type UrlFieldSize } from '../../ui/actions/UrlField'
import { branchNoteState } from '../repo/branch-note'
import { UrlFieldController } from './url-field-controller'
import { type FieldStatus, fieldState } from './url-field-flow'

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

interface HomeUrlFieldProps {
  // `lg` in the hero; `md` with its label on a page that lets an address be fixed in place.
  size?: UrlFieldSize
  showLabel?: boolean
  initialValue?: string
}

/** The hero's field: checks the format, asks the server about the repository, then goes there. */
export function HomeUrlField({ size = 'lg', showLabel, initialValue = '' }: HomeUrlFieldProps) {
  const [value, setValue] = useState(initialValue)
  const [status, setStatus] = useState<FieldStatus>({ kind: 'help' })
  const inputRef = useRef<HTMLInputElement>(null)
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const navigateRef = useRef(navigate)
  navigateRef.current = navigate
  const [controller] = useState(
    () =>
      new UrlFieldController({
        queryClient,
        show: setStatus,
        navigate: (path, branchNote) =>
          navigateRef.current(
            path,
            branchNote ? { state: branchNoteState(branchNote) } : undefined,
          ),
        focus: (select) => {
          inputRef.current?.focus()
          if (select) {
            inputRef.current?.select()
          }
        },
      }),
  )
  useEffect(() => controller.attach(), [controller])

  return (
    <UrlField
      size={size}
      showLabel={showLabel}
      state={fieldState(status)}
      value={value}
      onChange={(next) => {
        setValue(next)
        controller.change(next)
      }}
      onClear={() => {
        setValue('')
        controller.clear()
      }}
      onSubmit={() => void controller.submit(value)}
      message={message(status)}
      submitLabel={TEXT.submit}
      submittingLabel={TEXT.submitting}
      inputRef={inputRef}
    />
  )
}
