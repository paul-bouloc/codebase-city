import {
  type FocusEvent,
  type KeyboardEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { rovingIndex } from '../actions/roving-index'
import { Icon } from '../brand/Icon'
import type { IconName } from '../brand/icons'
import styles from './RowMenu.module.css'

const TEXT = {
  newTab: ' (opens in a new tab)',
}

export interface RowMenuItem {
  key: string
  label: string
  icon?: IconName
  // A button, or a link when `href` is given.
  onSelect?: () => void
  href?: string
  // A link to another site, in a new tab.
  external?: boolean
}

interface RowMenuProps {
  // "Actions for lena-okafor": the trigger shows only "…".
  label: string
  items: readonly RowMenuItem[]
}

/**
 * The "…" menu of a table row, with the account menu's keyboard: arrows open it and move, Esc
 * and Tab close it. It hangs in the top layer, so the table's frame never cuts it.
 */
export function RowMenu({ label, items }: RowMenuProps) {
  // The item to focus while open, or null when closed.
  const [focused, setFocused] = useState<number | null>(null)
  const open = focused !== null
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popupRef = useRef<HTMLDivElement>(null)
  const itemRefs = useRef<(HTMLElement | null)[]>([])
  const menuId = useId()

  // Placed under the trigger, its right edge on the trigger's, before it shows.
  useLayoutEffect(() => {
    const popup = popupRef.current
    const trigger = triggerRef.current
    if (!open || !popup || !trigger) {
      return
    }
    if (!popup.matches(':popover-open')) {
      popup.showPopover?.()
    }
    const box = trigger.getBoundingClientRect()
    const below = box.bottom + 6
    const height = popup.offsetHeight
    // Above the trigger when there is no room below.
    const top = below + height > window.innerHeight ? box.top - 6 - height : below
    popup.style.top = `${Math.max(8, top)}px`
    popup.style.left = `${Math.max(8, box.right - popup.offsetWidth)}px`
  }, [open])

  useEffect(() => {
    if (focused !== null) {
      itemRefs.current[focused]?.focus()
    }
  }, [focused])

  // A scroll would leave the menu behind: it closes.
  useEffect(() => {
    if (!open) {
      return
    }
    const onScroll = (event: Event) => {
      if (!popupRef.current?.contains(event.target as Node)) {
        setFocused(null)
      }
    }
    window.addEventListener('scroll', onScroll, true)
    return () => window.removeEventListener('scroll', onScroll, true)
  }, [open])

  const close = (returnFocus: boolean) => {
    setFocused(null)
    if (returnFocus) {
      triggerRef.current?.focus()
    }
  }

  const handleTriggerKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      setFocused(event.key === 'ArrowDown' ? 0 : items.length - 1)
    }
  }

  const handleKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (open && event.key === 'Escape') {
      event.preventDefault()
      close(true)
    }
  }

  const handleMenuKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = rovingIndex(
      event.key,
      focused ?? 0,
      Array<boolean>(items.length).fill(false),
      'vertical',
    )
    if (next !== null) {
      event.preventDefault()
      setFocused(next)
    }
  }

  const handleBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (open && !event.currentTarget.contains(event.relatedTarget)) {
      close(false)
    }
  }

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Esc and the focus leaving close the menu
    <div className={styles.wrapper} onBlur={handleBlur} onKeyDown={handleKey}>
      <button
        ref={triggerRef}
        type="button"
        className={styles.trigger}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={label}
        // Safari does not focus a button pressed: the open menu would lose the focus to nothing,
        // close, and the click would open it again. Pressed while open, the focus stays.
        onMouseDown={(event) => {
          if (open) {
            event.preventDefault()
          }
        }}
        onClick={() => (open ? close(true) : setFocused(0))}
        onKeyDown={handleTriggerKey}
      >
        {/* Drawn, not typed: a "…" sits on the text's baseline, under the button's centre. */}
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
          <circle cx="3" cy="8" r="1.5" fill="currentColor" />
          <circle cx="8" cy="8" r="1.5" fill="currentColor" />
          <circle cx="13" cy="8" r="1.5" fill="currentColor" />
        </svg>
      </button>
      {open && (
        <div
          ref={popupRef}
          popover="manual"
          className={styles.popup}
          // Focusable, so a click on its padding keeps the focus inside and the menu open.
          tabIndex={-1}
        >
          <div
            id={menuId}
            role="menu"
            aria-label={label}
            className={styles.menu}
            onKeyDown={handleMenuKey}
          >
            {items.map((item, index) => {
              const content = (
                <>
                  {item.icon && <Icon name={item.icon} size={18} />}
                  {item.label}
                  {item.external && (
                    <>
                      <span className="visually-hidden">{TEXT.newTab}</span>
                      <Icon name="external" size={14} className={styles.trailing} />
                    </>
                  )}
                </>
              )
              const ref = (element: HTMLElement | null) => {
                itemRefs.current[index] = element
              }
              return item.href ? (
                <a
                  key={item.key}
                  ref={ref}
                  role="menuitem"
                  tabIndex={-1}
                  href={item.href}
                  className={styles.item}
                  {...(item.external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
                  onClick={(event) => {
                    // Back on the trigger, as for a button: a new tab leaves the focus here.
                    close(true)
                    if (item.onSelect) {
                      event.preventDefault()
                      item.onSelect()
                    }
                  }}
                >
                  {content}
                </a>
              ) : (
                <button
                  key={item.key}
                  ref={ref}
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  className={styles.item}
                  onClick={() => {
                    // Back on the trigger first: a dialog opened next returns there on closing.
                    close(true)
                    item.onSelect?.()
                  }}
                >
                  {content}
                </button>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
