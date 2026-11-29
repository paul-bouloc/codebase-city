import { type FocusEvent, type KeyboardEvent, useEffect, useId, useRef, useState } from 'react'
import { rovingIndex } from '../actions/roving-index'
import { Icon } from '../brand/Icon'
import styles from './FloatingSelect.module.css'

export interface SelectOption<T extends string> {
  value: T
  label: string
}

interface FloatingSelectProps<T extends string> {
  // Written small above the value: "Period".
  label: string
  options: readonly SelectOption<T>[]
  value: T
  onChange: (value: T) => void
}

// A 150 × 40 picker above an admin table: its label over its value, and a list that opens below
// as the account menu does. The button is named by both, so the value is heard with the label.
export function FloatingSelect<T extends string>({
  label,
  options,
  value,
  onChange,
}: FloatingSelectProps<T>) {
  // The option to focus while open, or null when closed.
  const [focused, setFocused] = useState<number | null>(null)
  const open = focused !== null
  const triggerRef = useRef<HTMLButtonElement>(null)
  const optionRefs = useRef<(HTMLDivElement | null)[]>([])
  const listId = useId()
  const labelId = useId()
  const valueId = useId()
  // An unknown value shows and selects nothing, as the segmented control does; the list then
  // opens on its first option.
  const current = options.findIndex((option) => option.value === value)
  const openAt = Math.max(0, current)

  useEffect(() => {
    if (focused !== null) {
      optionRefs.current[focused]?.focus()
    }
  }, [focused])

  const close = (returnFocus: boolean) => {
    setFocused(null)
    if (returnFocus) {
      triggerRef.current?.focus()
    }
  }

  const choose = (index: number) => {
    const option = options[index]
    if (option) {
      onChange(option.value)
    }
    close(true)
  }

  const handleTriggerKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      setFocused(openAt)
    }
  }

  const handleListKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (focused === null) {
      return
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      choose(focused)
      return
    }
    const next = rovingIndex(
      event.key,
      focused,
      Array<boolean>(options.length).fill(false),
      'vertical',
    )
    if (next !== null) {
      event.preventDefault()
      setFocused(next)
    }
  }

  // On the whole widget, so Esc works wherever the focus is while open.
  const handleEscape = (event: KeyboardEvent<HTMLDivElement>) => {
    if (open && event.key === 'Escape') {
      event.preventDefault()
      close(true)
    }
  }

  // Tab, or a click anywhere else, takes the focus out: the list closes.
  const handleBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (open && !event.currentTarget.contains(event.relatedTarget)) {
      close(false)
    }
  }

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Esc and the focus leaving close the list
    <div className={styles.wrapper} onBlur={handleBlur} onKeyDown={handleEscape}>
      <button
        ref={triggerRef}
        type="button"
        className={styles.trigger}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-labelledby={`${labelId} ${valueId}`}
        // While open, a press keeps the focus on the option (Safari would otherwise blur it to
        // nothing, closing the list before the click reopens it); the click then closes.
        onMouseDown={(event) => {
          if (open) {
            event.preventDefault()
          }
        }}
        onClick={() => (open ? close(true) : setFocused(openAt))}
        // Shift+Tab from an option comes back here: the list closes rather than stay open
        // behind a trigger whose keys only open it.
        onFocus={() => {
          if (open) {
            close(false)
          }
        }}
        onKeyDown={handleTriggerKey}
      >
        <span className={styles.text}>
          <span id={labelId} className={styles.label}>
            {label}
          </span>
          <span id={valueId} className={styles.value}>
            {options[current]?.label}
          </span>
        </span>
        <Icon name="chevron-down" size={14} className={styles.chevron} />
      </button>

      {open && (
        <div
          id={listId}
          role="listbox"
          aria-labelledby={labelId}
          // Focusable, so a click between the options keeps the focus inside and the list open.
          tabIndex={-1}
          className={styles.list}
          onKeyDown={handleListKey}
        >
          {options.map((option, index) => (
            // biome-ignore lint/a11y/useKeyWithClickEvents: the listbox takes the keys for its options
            <div
              key={option.value}
              ref={(element) => {
                optionRefs.current[index] = element
              }}
              role="option"
              tabIndex={-1}
              aria-selected={index === current}
              className={styles.option}
              onClick={() => choose(index)}
            >
              {option.label}
              {index === current && <Icon name="check" size={16} className={styles.check} />}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
