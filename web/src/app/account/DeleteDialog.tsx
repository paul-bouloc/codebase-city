import { useEffect, useRef, useState } from 'react'
import { Button } from '../../ui/actions/Button'
import { ConfirmField } from '../../ui/actions/ConfirmField'
import { confirmationMatches } from '../../ui/actions/confirmation'
import { LinkButton } from '../../ui/actions/LinkButton'
import { Dialog } from '../../ui/feedback/Dialog'
import { InlineAlert } from '../../ui/feedback/InlineAlert'
import { LiveRegion } from '../../ui/feedback/LiveRegion'
import type { DeletePhase } from './account-text'
import styles from './DeleteDialog.module.css'
import { Islet } from './Islet'

const TEXT = {
  title: 'Delete your account?',
  body: 'This removes your GitHub connection and your analysis history. Cities you built stay public in the gallery. This can’t be undone.',
  cancel: 'Cancel',
  delete: 'Delete account',
  deleting: 'Deleting…',
  tryAgain: 'Try again',
  failedTitle: 'We couldn’t delete your account.',
  failedBody: 'Nothing was removed and you’re still signed in. Try again in a moment.',
  doneTitle: 'Your account is deleted',
  doneBody:
    'You’re signed out. Your analysis history is gone; the cities you built stay in the gallery for everyone. Thanks for visiting.',
  home: 'Back to the home page',
}

interface DeleteDialogProps {
  open: boolean
  login: string
  phase: DeletePhase
  onDelete: () => void
  // Cancel, Esc, the scrim: ignored while the deletion runs. Once done, they lead home, like the
  // button.
  onClose: () => void
}

// Deleting one's account: type the login, then delete. Once done, the dialog only leads home.
export function DeleteDialog({ open, login, phase, onDelete, onClose }: DeleteDialogProps) {
  const [value, setValue] = useState('')
  const field = useRef<HTMLInputElement>(null)
  const home = useRef<HTMLAnchorElement>(null)

  // Each opening starts from an empty field.
  useEffect(() => {
    if (open) {
      setValue('')
    }
  }, [open])

  // The button that had the focus is gone: the way home takes it.
  useEffect(() => {
    if (phase === 'done') {
      home.current?.focus()
    }
  }, [phase])

  if (phase === 'done') {
    return (
      <Dialog
        open={open}
        onClose={onClose}
        title={TEXT.doneTitle}
        // The same as before, so the dialog stays open: the way home takes the focus above.
        initialFocus={field}
        layout="message"
        art={<Islet />}
        actions={
          <LinkButton
            ref={home}
            variant="primary"
            href="/"
            onClick={(event) => {
              // Home in place of this page: Back must not come back to a signed-out account page.
              event.preventDefault()
              onClose()
            }}
          >
            {TEXT.home}
          </LinkButton>
        }
      >
        <p>{TEXT.doneBody}</p>
      </Dialog>
    )
  }

  const matches = confirmationMatches(value, login)
  const deleting = phase === 'deleting'
  return (
    <Dialog
      open={open}
      onClose={() => {
        if (!deleting) {
          onClose()
        }
      }}
      title={TEXT.title}
      initialFocus={field}
      actions={
        <>
          <Button onClick={onClose} disabled={deleting}>
            {TEXT.cancel}
          </Button>
          <Button
            variant="danger"
            className={styles.delete}
            blocked={!matches}
            loading={deleting}
            loadingLabel={TEXT.deleting}
            onClick={onDelete}
          >
            {phase === 'failed' ? TEXT.tryAgain : TEXT.delete}
          </Button>
        </>
      }
    >
      <p>{TEXT.body}</p>
      <ConfirmField
        expected={login}
        value={value}
        onChange={setValue}
        readOnly={deleting}
        inputRef={field}
      />
      <LiveRegion>
        {phase === 'failed' && (
          <InlineAlert tone="error" title={TEXT.failedTitle}>
            {TEXT.failedBody}
          </InlineAlert>
        )}
      </LiveRegion>
    </Dialog>
  )
}
