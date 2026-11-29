import {
  type KeyboardEvent,
  type PointerEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { Icon } from '../brand/Icon'
import styles from './ReorderList.module.css'
import { dragShift, dragTarget, keyMove } from './reorder'

export const REORDER_TEXT = {
  hint: 'Use the up and down arrows to move it.',
  earlier: (name: string) => `Move ${name} earlier`,
  later: (name: string) => `Move ${name} later`,
  first: (name: string) => `Move ${name} earlier, already first`,
  last: (name: string) => `Move ${name} later, already last`,
}

export interface ReorderItem {
  key: string
  // "fastapi/fastapi", in mono.
  name: string
}

interface ReorderListProps {
  // Names the list: "Featured order".
  label: string
  items: readonly ReorderItem[]
  onMove: (key: string, to: number) => void
  // A line that confirms the last move: "fastapi/fastapi moved to #2 · saved".
  status?: string
}

type FocusPart = 'item' | 'earlier' | 'later'

interface Drag {
  key: string
  from: number
  startY: number
  dy: number
  pitch: number
}

// An ordered list put in order by a drag at the mouse, by the arrows on the focused item, or by
// two buttons per item for touch.
export function ReorderList({ label, items, onMove, status }: ReorderListProps) {
  const hintId = useId()
  const [drag, setDrag] = useState<Drag | null>(null)
  const elements = useRef(new Map<string, HTMLElement>())
  // Moving an element in the page can drop its focus: it is given back once the order is drawn.
  const refocus = useRef<{ key: string; part: FocusPart } | null>(null)
  // The place last asked for by a key, until the new order is drawn: two keys pressed before a
  // render move the item two places, not one.
  const asked = useRef<{ key: string; index: number } | null>(null)

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new order is the moment to forget
  useLayoutEffect(() => {
    asked.current = null
  }, [items])

  useLayoutEffect(() => {
    const wanted = refocus.current
    if (!wanted) {
      return
    }
    refocus.current = null
    const element = elements.current.get(`${wanted.key}:${wanted.part}`)
    if (element && document.activeElement !== element) {
      element.focus()
    }
  })

  const register = (key: string, part: FocusPart) => (element: HTMLElement | null) => {
    if (element) {
      elements.current.set(`${key}:${part}`, element)
    } else {
      elements.current.delete(`${key}:${part}`)
    }
  }

  const move = (key: string, from: number, to: number, part: FocusPart) => {
    if (to === from) {
      return
    }
    refocus.current = { key, part }
    onMove(key, to)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLLIElement>, key: string, index: number) => {
    // Keys wait while the mouse holds an item.
    if (event.target !== event.currentTarget || drag) {
      return
    }
    const from = asked.current?.key === key ? asked.current.index : index
    const result = keyMove(event.key, from, items.length)
    if (result.kind === 'ignore') {
      return
    }
    event.preventDefault()
    if (result.kind === 'move') {
      asked.current = { key, index: result.to }
      move(key, from, result.to, 'item')
    }
  }

  const onPointerDown = (event: PointerEvent<HTMLLIElement>, key: string, index: number) => {
    // A drag is for the mouse; touch keeps scrolling the page and has the buttons.
    if (
      event.pointerType !== 'mouse' ||
      event.button !== 0 ||
      (event.target as HTMLElement).closest('button')
    ) {
      return
    }
    const element = event.currentTarget
    const next = element.nextElementSibling ?? element.previousElementSibling
    const pitch = next
      ? Math.abs(next.getBoundingClientRect().top - element.getBoundingClientRect().top)
      : element.offsetHeight
    element.setPointerCapture(event.pointerId)
    setDrag({ key, from: index, startY: event.clientY, dy: 0, pitch })
  }

  const onPointerMove = (event: PointerEvent<HTMLLIElement>) => {
    setDrag((current) => (current ? { ...current, dy: event.clientY - current.startY } : current))
  }

  // Dropped where the pointer is now: the last move may not be drawn yet.
  const drop = (event: PointerEvent<HTMLLIElement>) => {
    if (drag) {
      const to = dragTarget(drag.from, event.clientY - drag.startY, drag.pitch, items.length)
      move(drag.key, drag.from, to, 'item')
    }
    setDrag(null)
  }

  // Cancelled, or the capture lost without a release (another window took the mouse).
  const cancelDrag = () => setDrag(null)

  const target = drag ? dragTarget(drag.from, drag.dy, drag.pitch, items.length) : -1

  return (
    <div className={styles.wrap}>
      <p role="status" className={styles.status}>
        {status}
      </p>
      <span id={hintId} hidden>
        {REORDER_TEXT.hint}
      </span>
      <ol aria-label={label} className={styles.list}>
        {items.map((item, index) => {
          const dragged = drag?.key === item.key
          const offset = dragged
            ? drag.dy
            : drag
              ? dragShift(index, drag.from, target, drag.pitch)
              : 0
          const first = index === 0
          const last = index === items.length - 1
          const classes = [
            styles.item,
            dragged && styles.dragged,
            drag && !dragged && styles.making,
          ]
            .filter(Boolean)
            .join(' ')
          return (
            <li
              key={item.key}
              ref={register(item.key, 'item')}
              // biome-ignore lint/a11y/noNoninteractiveTabindex: the item itself takes the arrows
              tabIndex={0}
              aria-describedby={hintId}
              className={classes}
              style={offset ? { transform: `translateY(${offset}px)` } : undefined}
              onKeyDown={(event) => onKeyDown(event, item.key, index)}
              onPointerDown={(event) => onPointerDown(event, item.key, index)}
              onPointerMove={drag ? onPointerMove : undefined}
              onPointerUp={drop}
              onPointerCancel={cancelDrag}
              onLostPointerCapture={cancelDrag}
            >
              <Icon name="grip" size={16} className={styles.grip} />
              <span className={styles.rank}>{index + 1}</span>
              <span className={styles.name} title={item.name}>
                {item.name}
              </span>
              <span className={styles.buttons}>
                <MoveButton
                  ref={register(item.key, 'earlier')}
                  icon="chevron-up"
                  label={first ? REORDER_TEXT.first(item.name) : REORDER_TEXT.earlier(item.name)}
                  inert={first}
                  onClick={() => move(item.key, index, index - 1, 'earlier')}
                />
                <MoveButton
                  ref={register(item.key, 'later')}
                  icon="chevron-down"
                  label={last ? REORDER_TEXT.last(item.name) : REORDER_TEXT.later(item.name)}
                  inert={last}
                  onClick={() => move(item.key, index, index + 1, 'later')}
                />
              </span>
            </li>
          )
        })}
      </ol>
    </div>
  )
}

interface MoveButtonProps {
  ref: (element: HTMLElement | null) => void
  icon: 'chevron-up' | 'chevron-down'
  label: string
  // First up, last down: stays focusable and says why in its name.
  inert: boolean
  onClick: () => void
}

function MoveButton({ ref, icon, label, inert, onClick }: MoveButtonProps) {
  return (
    <button
      ref={ref}
      type="button"
      className={styles.move}
      aria-label={label}
      aria-disabled={inert || undefined}
      onClick={inert ? undefined : onClick}
    >
      <Icon name={icon} size={16} />
    </button>
  )
}
