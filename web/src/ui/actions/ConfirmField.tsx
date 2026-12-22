import { type Ref, useId } from 'react'
import { Icon } from '../brand/Icon'
import styles from './ConfirmField.module.css'
import { confirmationMatches } from './confirmation'

const TEXT = {
  label: (expected: string) => (
    <>
      Type <code>{expected}</code> to confirm
    </>
  ),
}

/** What the help says: before typing, while it does not match, once it does. */
export interface ConfirmHelp {
  empty: string
  mismatch: string
  match: string
}

// The account's: the login is what one types.
const LOGIN_HELP: ConfirmHelp = {
  empty: 'The delete button unlocks when the login matches.',
  mismatch: 'Keep typing: it must match your login exactly.',
  match: 'Login matches.',
}

interface ConfirmFieldProps {
  // The value to type: the user's login, a repository's name.
  expected: string
  value: string
  onChange: (value: string) => void
  // While the action runs, the value can no longer change.
  readOnly?: boolean
  // For a dialog to start its focus here.
  inputRef?: Ref<HTMLInputElement>
  // The help's id, for the blocked button to point to its reason.
  helpId?: string
  // The login's help by default.
  help?: ConfirmHelp
}

// Guards an irreversible action. The page blocks its button until `confirmationMatches`.
export function ConfirmField({
  expected,
  value,
  onChange,
  readOnly = false,
  inputRef,
  helpId: givenHelpId,
  help: helpText = LOGIN_HELP,
}: ConfirmFieldProps) {
  const id = useId()
  const helpId = givenHelpId ?? `${id}-help`
  const matches = confirmationMatches(value, expected)
  const help = matches ? helpText.match : value.trim() === '' ? helpText.empty : helpText.mismatch

  return (
    <div className={styles.field} data-state={matches ? 'match' : 'pending'}>
      <label htmlFor={id} className={styles.label}>
        {TEXT.label(expected)}
      </label>
      <div className={styles.box}>
        <input
          ref={inputRef}
          id={id}
          className={styles.input}
          type="text"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          aria-describedby={helpId}
          readOnly={readOnly}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
        {matches && <Icon name="check" size={20} className={styles.check} />}
      </div>
      {/* Permanent region: only the text changes, so every change is announced. */}
      <p id={helpId} className={styles.help} aria-live="polite" aria-atomic="true">
        {help}
      </p>
    </div>
  )
}
