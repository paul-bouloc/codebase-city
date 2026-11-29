import type { ReactNode } from 'react'
import styles from './FilterChip.module.css'

interface FilterChipsProps {
  // The group's name: "Status".
  label: string
  children: ReactNode
}

// The status chips above an admin table: each one narrows the rows on its own.
export function FilterChips({ label, children }: FilterChipsProps) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset would draw a frame and a legend
    <div role="group" aria-label={label} className={styles.group}>
      {children}
    </div>
  )
}

interface FilterChipProps {
  pressed: boolean
  onChange: (pressed: boolean) => void
  children: ReactNode
}

// A toggle button, h 32: pressed, it is filled in Harbor's soft tone.
export function FilterChip({ pressed, onChange, children }: FilterChipProps) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      className={styles.chip}
      onClick={() => onChange(!pressed)}
    >
      {children}
    </button>
  )
}
