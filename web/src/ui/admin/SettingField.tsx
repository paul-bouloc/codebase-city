import { Icon } from '../brand/Icon'
import styles from './SettingField.module.css'

interface SettingFieldProps {
  id: string
  label: string
  // Inside the frame, on the right: "analyses", "MB". None for a time.
  unit?: string
  // "Default 10 analyses · 1 to 200".
  help: string
  value: string
  onChange: (value: string) => void
  // Checks the field: errors show on leaving it, not while typing.
  onLeave: () => void
  changed: boolean
  error?: string
  // Accepts a fraction: "2.5" GB.
  decimal?: boolean
  // A time of day ("15:00") instead of a number.
  time?: boolean
  // While the form is being saved.
  readOnly?: boolean
}

// One row of the settings form: label, field with its unit, then the default and the rule.
export function SettingField({
  id,
  label,
  unit,
  help,
  value,
  onChange,
  onLeave,
  changed,
  error,
  decimal = false,
  time = false,
  readOnly = false,
}: SettingFieldProps) {
  const helpId = `${id}-help`
  const errorId = `${id}-error`
  const unitId = `${id}-unit`
  const described = [error && errorId, unit && unitId, helpId].filter(Boolean).join(' ')
  const classes = [styles.frame, changed && styles.changed, error && styles.invalid]
    .filter(Boolean)
    .join(' ')

  return (
    <div className={styles.row}>
      <label htmlFor={id} className={styles.label}>
        {label}
      </label>
      <div className={classes}>
        <input
          id={id}
          type={time ? 'time' : 'text'}
          inputMode={time ? undefined : decimal ? 'decimal' : 'numeric'}
          autoComplete="off"
          spellCheck={false}
          readOnly={readOnly}
          className={styles.input}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onBlur={onLeave}
          aria-invalid={error ? true : undefined}
          aria-describedby={described}
        />
        {unit && (
          <span id={unitId} className={styles.unit}>
            {unit}
          </span>
        )}
      </div>
      <p id={helpId} className={styles.help}>
        {help}
        {changed && ' · changed'}
      </p>
      {error && (
        <p id={errorId} role="alert" className={styles.error}>
          <Icon name="alert-circle" size={16} />
          {error}
        </p>
      )}
    </div>
  )
}
