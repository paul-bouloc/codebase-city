import { forwardRef, type KeyboardEvent, type RefObject, useEffect, useId, useRef } from 'react'
import { Icon } from '../../../ui/brand/Icon'
import { QuestionPanel } from './QuestionPanel'
import styles from './StartPanel.module.css'
import { type StartList, type StartRow, startRows } from './start'
import {
  CONDUCTORS_NOTE,
  conductorReason,
  entryReason,
  groupHeading,
  NO_CONDUCTOR,
  NO_ENTRY,
  START_HELP,
  START_QUESTION,
  startSummary,
} from './start-text'

const TEXT = {
  entries: 'ENTRY POINTS',
  conductors: 'CONDUCTORS',
  list: 'Where to start',
}

interface StartPanelProps {
  list: StartList
  /** The active row, entry points then conductors. */
  active: number | null
  /** The rows' box: the focus goes there as the answer opens. */
  listRef: RefObject<HTMLDivElement | null>
  onActive: (row: number) => void
  /** Enter, or a click: flies to the row's file or folder and selects it. */
  onOpen: (row: StartRow) => void
  onBack: () => void
  onCollapse: () => void
}

/** The answer to "Where do I start?": the entry points, then the conductors, one row active. */
export const StartPanel = forwardRef<HTMLHeadingElement, StartPanelProps>(function StartPanel(
  { list, active, listRef, onActive, onOpen, onBack, onCollapse },
  titleRef,
) {
  const id = useId()
  const rows = startRows(list)
  const entries = list.entries.length
  const conductors = list.conductors.length
  const summary = startSummary(list)
  const optionId = (at: number) => `${id}-row-${at}`

  // The active row stays in view as the keys go through the list.
  const box = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (active !== null) {
      document.getElementById(`${id}-row-${active}`)?.scrollIntoView?.({ block: 'nearest' })
    }
  }, [id, active])

  // Keys faster than renders each go on from the row the one before asked for.
  const asked = useRef(active)
  asked.current = active
  const handleKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey || rows.length === 0) {
      return
    }
    const from = asked.current ?? -1
    const move = (to: number) => {
      const row = Math.max(0, Math.min(rows.length - 1, to))
      asked.current = row
      onActive(row)
    }
    switch (event.key) {
      case 'ArrowDown':
        move(from + 1)
        break
      case 'ArrowUp':
        move(from - 1)
        break
      case 'Home':
        move(0)
        break
      case 'End':
        move(rows.length - 1)
        break
      case 'Enter': {
        const row = asked.current === null ? undefined : rows[asked.current]
        if (row) {
          onOpen(row)
        }
        break
      }
      // Space would start the tour: the list takes it.
      case ' ':
        break
      default:
        return
    }
    event.preventDefault()
  }

  const group = (name: string, count: number, from: number, note: string | null) => (
    // biome-ignore lint/a11y/useSemanticElements: a group of options in a listbox, not of fields
    <div role="group" aria-labelledby={`${id}-${name}`} className={styles.group}>
      <span id={`${id}-${name}`} className={styles.heading}>
        {groupHeading(name, count)}
      </span>
      {note && <span className={styles.note}>{note}</span>}
      {rows.slice(from, from + count).map((row, at) => (
        <Row
          key={row.path}
          id={optionId(from + at)}
          row={row}
          active={from + at === active}
          onClick={() => {
            box.current?.focus({ preventScroll: true })
            onActive(from + at)
            onOpen(row)
          }}
        />
      ))}
    </div>
  )
  const empty = (name: string, text: { title: string; detail: string }) => (
    <div className={styles.group}>
      <span className={styles.heading}>{groupHeading(name, 0)}</span>
      <div role="status" className={styles.empty}>
        <Icon name="info" size={20} />
        <span className={styles.emptyWords}>
          <b className={styles.emptyTitle}>{text.title}</b>
          <span className={styles.emptyDetail}>{text.detail}</span>
        </span>
      </div>
    </div>
  )

  return (
    <QuestionPanel
      ref={titleRef}
      title={START_QUESTION.title}
      subtitle={START_QUESTION.subtitle}
      onBack={onBack}
      onCollapse={onCollapse}
    >
      <p className={styles.summary}>
        <b>{summary.entries}</b> and <b>{summary.conductors}</b>
        {summary.rest && <span className={styles.rest}> {summary.rest}</span>}
      </p>
      {entries === 0 && empty(TEXT.entries, NO_ENTRY)}
      {rows.length > 0 && (
        <div
          ref={(element) => {
            box.current = element
            listRef.current = element
          }}
          role="listbox"
          tabIndex={0}
          aria-label={TEXT.list}
          aria-describedby={`${id}-help`}
          aria-activedescendant={active === null ? undefined : optionId(active)}
          className={styles.list}
          onKeyDown={handleKey}
        >
          {entries > 0 && group(TEXT.entries, entries, 0, null)}
          {conductors > 0 && group(TEXT.conductors, conductors, entries, CONDUCTORS_NOTE)}
        </div>
      )}
      {conductors === 0 && empty(TEXT.conductors, NO_CONDUCTOR)}
      {rows.length > 0 && (
        <p id={`${id}-help`} className={styles.help}>
          {START_HELP}
        </p>
      )}
    </QuestionPanel>
  )
})

interface RowProps {
  id: string
  row: StartRow
  active: boolean
  onClick: () => void
}

/** A place to start: its tile, its name and folder, and why it is one. */
function Row({ id, row, active, onClick }: RowProps) {
  const path = row.path === '/' ? '' : row.path
  const slash = path.lastIndexOf('/')
  const name = row.folder ? `${path.slice(slash + 1) || '/'}/` : path.slice(slash + 1)
  const folder = slash < 0 ? '' : path.slice(0, slash + 1)
  const said =
    row.kind === 'entry'
      ? entryReason(row)
      : { reason: conductorReason(row.dependencies), command: null }
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the listbox takes the keys for its rows
    <div
      id={id}
      role="option"
      aria-selected={active}
      // Pointed at by the listbox, never focused (aria-activedescendant).
      tabIndex={-1}
      className={active ? `${styles.row} ${styles.active}` : styles.row}
      // The listbox keeps the focus: a press here must not move it before the click.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      <span className={styles.tile}>
        <Icon name={row.kind === 'entry' ? 'entry-point' : 'conductor'} size={16} />
      </span>
      <span className={styles.words}>
        <span className={styles.where}>
          <span className={styles.name}>{name}</span>
          {folder && (
            <span className={styles.folder}>
              <span className={styles.folderText}>{folder}</span>
            </span>
          )}
        </span>
        <span className={styles.reason}>
          {said.reason}
          {said.command && (
            <>
              {' · '}
              <code className={styles.command}>{said.command}</code>
            </>
          )}
        </span>
      </span>
    </div>
  )
}
