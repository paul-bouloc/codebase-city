import { useId } from 'react'
import { Button } from '../actions/Button'
import styles from './SaveBar.module.css'

export const SAVE_BAR_TEXT = {
  discard: 'Discard',
  save: 'Save',
  saving: 'Saving…',
}

interface SaveBarProps {
  // "No unsaved changes", "1 unsaved change · …", "1 field needs a fix before saving."
  message: string
  // The message is a fix to make: written in red.
  invalid?: boolean
  dirty: boolean
  saving?: boolean
  onDiscard: () => void
  onSave: () => void
}

// The bar stuck to the bottom of the settings form. Save stays readable when it cannot act, tied to
// the message that says why.
export function SaveBar({
  message,
  invalid = false,
  dirty,
  saving = false,
  onDiscard,
  onSave,
}: SaveBarProps) {
  const messageId = useId()
  const blocked = !dirty || invalid

  return (
    <div className={styles.bar}>
      <p
        id={messageId}
        className={invalid ? `${styles.message} ${styles.invalid}` : styles.message}
      >
        {message}
      </p>
      <div className={styles.actions}>
        <Button
          variant="ghost"
          blocked={!dirty || saving}
          aria-describedby={dirty ? undefined : messageId}
          onClick={onDiscard}
        >
          {SAVE_BAR_TEXT.discard}
        </Button>
        <Button
          variant="primary"
          blocked={blocked}
          loading={saving}
          loadingLabel={SAVE_BAR_TEXT.saving}
          aria-describedby={blocked ? messageId : undefined}
          onClick={onSave}
        >
          {SAVE_BAR_TEXT.save}
        </Button>
      </div>
    </div>
  )
}
