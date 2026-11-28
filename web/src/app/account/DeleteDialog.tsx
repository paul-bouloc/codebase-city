import { useEffect, useId, useRef, useState } from 'react'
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
// The page mounts it anew at each opening, so the field always starts empty.
export function DeleteDialog({ open, login, phase, onDelete, onClose }: DeleteDialogProps) {
  const [value, setValue] = useState('')
  const field = useRef<HTMLInputElement>(null)
  const home = useRef<HTMLAnchorElement>(null)
  const helpId = useId()
  const doneId = useId()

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
        layout="message"
        art={<Islet />}
        actions={
          <LinkButton
            ref={home}
            variant="primary"
            href="/"
            // The focus lands here: the message is read with it, the dialog having opened before.
            aria-describedby={doneId}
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
        <p id={doneId}>
          <span className="visually-hidden">{TEXT.doneTitle}. </span>
          {TEXT.doneBody}
        </p>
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
            aria-describedby={matches ? undefined : helpId}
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
        helpId={helpId}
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
