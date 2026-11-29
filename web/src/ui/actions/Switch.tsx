import styles from './Switch.module.css'

// `sm` (40 × 24) is for the admin only, at the mouse.
export type SwitchSize = 'sm' | 'md'

// Named either by a text beside it or, in a table cell, by a label of its own.
type SwitchName = { labelledBy: string; label?: never } | { label: string; labelledBy?: never }

type SwitchProps = SwitchName & {
  checked: boolean
  onChange: (checked: boolean) => void
  /** The id of the text that says what it does now. */
  describedBy?: string
  size?: SwitchSize
}

/** An on and off switch, 44 × 26 (40 × 24 in `sm`): a native button with the switch role. */
export function Switch({
  checked,
  onChange,
  labelledBy,
  label,
  describedBy,
  size = 'md',
}: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-labelledby={labelledBy}
      aria-label={label}
      aria-describedby={describedBy}
      className={size === 'sm' ? `${styles.switch} ${styles.sm}` : styles.switch}
      onClick={() => onChange(!checked)}
    >
      <span className={styles.thumb} aria-hidden="true" />
    </button>
  )
}
