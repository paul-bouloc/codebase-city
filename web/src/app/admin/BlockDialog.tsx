import { useId, useRef, useState } from 'react'
import { Button } from '../../ui/actions/Button'
import { Dialog } from '../../ui/feedback/Dialog'
import { InlineAlert } from '../../ui/feedback/InlineAlert'
import { LiveRegion } from '../../ui/feedback/LiveRegion'
import styles from './BlockDialog.module.css'
import { blockEffect, MAX_REASON } from './users-text'

const TEXT = {
  title: (login: string) => `Block ${login}?`,
  reason: 'Reason',
  hint: ' · required, only visible to admins',
  counter: (length: number) => `${length} / ${MAX_REASON} characters`,
  missing: 'Write a reason before blocking. It’s kept in the audit log.',
  cancel: 'Cancel',
  block: (login: string) => `Block ${login}`,
  blocking: 'Blocking…',
  tryAgain: 'Try again',
  failedTitle: 'The block couldn’t be saved.',
  failedBody: 'Nothing was changed. Try again in a moment.',
}

/** Where the block stands: `asking` until confirmed, then the server's answer. */
export type BlockPhase = 'asking' | 'blocking' | 'failed'

interface BlockDialogProps {
  login: string
  phase: BlockPhase
  onBlock: (reason: string) => void
  // Ignored while the block is under way.
  onClose: () => void
}

/**
 * Blocking a user: a reason, then the red button that names the action. The page mounts it anew
 * at each opening, so the reason always starts empty.
 */
export function BlockDialog({ login, phase, onBlock, onClose }: BlockDialogProps) {
  const [reason, setReason] = useState('')
  const [missing, setMissing] = useState(false)
  const field = useRef<HTMLTextAreaElement>(null)
  const fieldId = useId()
  const errorId = useId()
  const counterId = useId()
  const blocking = phase === 'blocking'
  const close = () => {
    if (!blocking) {
      onClose()
    }
  }
  const confirm = () => {
    // The error shows as the button is pressed: the button itself is never disabled.
    if (!reason.trim()) {
      setMissing(true)
      field.current?.focus()
      return
    }
    onBlock(reason.trim())
  }
  return (
    <Dialog
      open
      onClose={close}
      title={TEXT.title(login)}
      initialFocus={field}
      actions={
        <>
          <Button onClick={close} disabled={blocking}>
            {TEXT.cancel}
          </Button>
          <Button
            variant="danger"
            loading={blocking}
            loadingLabel={TEXT.blocking}
            onClick={confirm}
          >
            {phase === 'failed' ? TEXT.tryAgain : TEXT.block(login)}
          </Button>
        </>
      }
    >
      <p>{blockEffect(login)}</p>
      <div className={styles.field}>
        <label htmlFor={fieldId} className={styles.label}>
          {TEXT.reason}
          <span className={styles.hint}>{TEXT.hint}</span>
        </label>
        <textarea
          ref={field}
          id={fieldId}
          className={styles.reason}
          rows={3}
          maxLength={MAX_REASON}
          value={reason}
          readOnly={blocking}
          aria-required="true"
          aria-invalid={missing || undefined}
          aria-describedby={missing ? `${errorId} ${counterId}` : counterId}
          onChange={(event) => {
            setReason(event.target.value)
            if (event.target.value.trim()) {
              setMissing(false)
            }
          }}
        />
        <span id={counterId} className={styles.counter}>
          {TEXT.counter(reason.length)}
        </span>
        {missing && (
          <p id={errorId} role="alert" className={styles.error}>
            {TEXT.missing}
          </p>
        )}
      </div>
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
