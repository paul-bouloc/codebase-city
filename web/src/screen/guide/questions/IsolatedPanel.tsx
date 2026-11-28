import {
  forwardRef,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react'
import { Button } from '../../../ui/actions/Button'
import { Icon } from '../../../ui/brand/Icon'
import { exactCount } from '../../../ui/display/count-format'
import { ScrollArea } from '../../../ui/display/ScrollArea'
import styles from './IsolatedPanel.module.css'
import { type IsolatedList, nameInIsland } from './isolated'
import { type IsolatedRow, isolatedKey, isolatedRows, rowId, SHOWN_FILES } from './isolated-rows'
import {
  fileLines,
  ISOLATED_HELP,
  ISOLATED_NOTE,
  ISOLATED_QUESTION,
  islandLabel,
  isolatedSummary,
  NO_ISOLATED,
  showMore,
} from './isolated-text'
import { QuestionPanel } from './QuestionPanel'

const TEXT = {
  list: 'Isolated files, by island',
  back: 'Back to questions',
}

/** What is open, and the active row, by its key. */
interface Opened {
  open: ReadonlySet<number>
  all: ReadonlySet<number>
  active: string | null
}

interface IsolatedPanelProps {
  list: IsolatedList
  /** Every file's path, by file. */
  filePaths: readonly string[]
  /** Every file's lines, by file. */
  fileLengths: readonly number[]
  /** The active file, by path: its island opens for it. */
  pick: string | null
  /** The rows' box: the focus goes there as the answer opens. */
  listRef: RefObject<HTMLDivElement | null>
  /** The active row's file, or none for an island's row or a link. */
  onActive: (path: string | null) => void
  /** Enter, or a click: flies to the file and selects it. */
  onOpen: (path: string) => void
  onBack: () => void
  onCollapse: () => void
}

/** The answer to "Which files are isolated?": islands, the first open, and their files. */
export const IsolatedPanel = forwardRef<HTMLHeadingElement, IsolatedPanelProps>(
  function IsolatedPanel(
    { list, filePaths, fileLengths, pick, listRef, onActive, onOpen, onBack, onCollapse },
    titleRef,
  ) {
    const id = useId()
    const [opened, setOpened] = useState(() => {
      const first: Opened = {
        open: new Set(list.islands.length > 0 ? [0] : []),
        all: new Set(),
        active: null,
      }
      return withFile(first, list, filePaths, pick) ?? first
    })
    // Keys faster than renders each go on from what the one before left.
    const now = useRef(opened)
    now.current = opened
    const set = (next: Opened) => {
      now.current = next
      setOpened(next)
    }
    // A file chosen elsewhere (the city) becomes the active row, its island opened for it. Worked
    // out while rendering, so that the first frame already shows it.
    const activeFile = opened.active?.startsWith('file-') ? Number(opened.active.slice(5)) : null
    if (pick !== null && (activeFile === null || filePaths[activeFile] !== pick)) {
      const next = withFile(opened, list, filePaths, pick)
      if (next) {
        set(next)
      }
    }
    const rows = isolatedRows(list, opened.open, opened.all)
    const active = rows.findIndex((row) => rowId(row) === opened.active)
    const optionId = (row: IsolatedRow) => `${id}-${rowId(row)}`
    const pathOf = (row: IsolatedRow | undefined) =>
      row?.kind === 'file' ? (filePaths[row.file] ?? null) : null

    // The active row stays in view as the keys go through the list.
    useEffect(() => {
      if (opened.active !== null) {
        document.getElementById(`${id}-${opened.active}`)?.scrollIntoView?.({ block: 'nearest' })
      }
    }, [id, opened.active])

    /** Makes this row of these rows active. */
    const activate = (next: Opened, row: IsolatedRow | undefined) => {
      set({ ...next, active: row ? rowId(row) : null })
      onActive(pathOf(row))
    }
    const toggle = (island: number, from: Opened) => {
      const open = new Set(from.open)
      if (!open.delete(island)) {
        open.add(island)
      }
      return { ...from, open }
    }
    const more = (island: number, from: Opened) => {
      const next = { ...from, all: new Set(from.all).add(island) }
      // The first file the link brought takes its place.
      const file = list.islands[island]?.files[SHOWN_FILES]
      activate(next, file === undefined ? undefined : { kind: 'file', island, file })
    }

    const handleKey = (event: KeyboardEvent<HTMLDivElement>) => {
      const from = now.current
      const shown = isolatedRows(list, from.open, from.all)
      const at = shown.findIndex((row) => rowId(row) === from.active)
      const action = isolatedKey(event.key, shown, at < 0 ? null : at, from.open)
      if (action === null || event.metaKey || event.ctrlKey || event.altKey) {
        return
      }
      event.preventDefault()
      switch (action.kind) {
        case 'move':
          activate(from, shown[action.to])
          break
        case 'open':
          set(toggle(action.island, from))
          break
        case 'close':
          activate(toggle(action.island, from), shown[action.to])
          break
        case 'more':
          more(action.island, from)
          break
        case 'select': {
          const path = filePaths[action.file]
          if (path !== undefined) {
            onOpen(path)
          }
          break
        }
        case 'none':
          break
      }
    }

    // A click acts on its row as Enter does, the rows keeping the focus.
    const click = (row: IsolatedRow) => {
      listRef.current?.focus({ preventScroll: true })
      const from = now.current
      if (row.kind === 'island') {
        activate(toggle(row.island, from), row)
      } else if (row.kind === 'more') {
        more(row.island, from)
      } else {
        activate(from, row)
        const path = filePaths[row.file]
        if (path !== undefined) {
          onOpen(path)
        }
      }
    }

    const summary = isolatedSummary(list.files, list.lines)
    return (
      <QuestionPanel
        ref={titleRef}
        title={ISOLATED_QUESTION.title}
        subtitle={ISOLATED_QUESTION.subtitle}
        onBack={onBack}
        onCollapse={onCollapse}
      >
        {list.files === 0 ? (
          <>
            <div role="status" className={styles.empty}>
              <Icon name="check" size={18} />
              <span className={styles.emptyWords}>
                <b className={styles.emptyTitle}>{NO_ISOLATED.title}</b>
                <span className={styles.emptyDetail}>{NO_ISOLATED.detail}</span>
              </span>
            </div>
            <div className={styles.actions}>
              <Button variant="secondary" icon="arrow-left" onClick={onBack}>
                {TEXT.back}
              </Button>
            </div>
          </>
        ) : (
          <>
            <p className={styles.summary}>
              <b>{summary.files}</b>
              {summary.lines}
              <span className={styles.rest}>{summary.rest}</span>
            </p>
            <ScrollArea
              ref={listRef}
              role="tree"
              tabIndex={0}
              aria-label={TEXT.list}
              aria-describedby={`${id}-help`}
              aria-activedescendant={active < 0 ? undefined : optionId(rows[active] as IsolatedRow)}
              className={styles.scroll}
              viewportClassName={styles.list}
              onKeyDown={handleKey}
            >
              {rows.map((row) => {
                const island = list.islands[row.island]
                const key = rowId(row)
                const on = opened.active === key
                if (!island) {
                  return null
                }
                if (row.kind === 'island') {
                  const open = opened.open.has(row.island)
                  return (
                    <Row
                      key={key}
                      id={optionId(row)}
                      level={1}
                      expanded={open}
                      label={islandLabel(island.name, island.files.length)}
                      selected={on}
                      className={on ? `${styles.island} ${styles.active}` : styles.island}
                      onClick={() => click(row)}
                    >
                      <Icon name={open ? 'chevron-down' : 'chevron-right'} size={14} />
                      <span className={styles.islandName}>{island.name}</span>
                      <span className={styles.count}>{exactCount(island.files.length)}</span>
                    </Row>
                  )
                }
                if (row.kind === 'more') {
                  return (
                    <Row
                      key={key}
                      id={optionId(row)}
                      level={2}
                      selected={on}
                      className={on ? `${styles.more} ${styles.moreActive}` : styles.more}
                      onClick={() => click(row)}
                    >
                      {showMore(row.more, island.name)}
                    </Row>
                  )
                }
                const named = nameInIsland(filePaths[row.file] ?? '', island.folder)
                return (
                  <Row
                    key={key}
                    id={optionId(row)}
                    level={2}
                    selected={on}
                    className={on ? `${styles.file} ${styles.active}` : styles.file}
                    onClick={() => click(row)}
                  >
                    <span className={styles.where}>
                      <span className={styles.name}>{named.name}</span>
                      {named.folder && (
                        <span className={styles.folder}>
                          <span className={styles.folderText}>{named.folder}</span>
                        </span>
                      )}
                    </span>
                    <span className={styles.lines}>{fileLines(fileLengths[row.file] ?? 0)}</span>
                  </Row>
                )
              })}
            </ScrollArea>
            <p className={styles.note}>{ISOLATED_NOTE}</p>
            <p id={`${id}-help`} className={styles.help}>
              {ISOLATED_HELP}
            </p>
          </>
        )}
      </QuestionPanel>
    )
  },
)

/**
 * What is open with this file the active row: its island, with as many files as it takes; null
 * for a file the list does not have.
 */
function withFile(
  from: Opened,
  list: IsolatedList,
  filePaths: readonly string[],
  pick: string | null,
): Opened | null {
  for (const [at, island] of list.islands.entries()) {
    const place = island.files.findIndex((file) => filePaths[file] === pick)
    if (place >= 0) {
      return {
        open: new Set(from.open).add(at),
        all: place >= SHOWN_FILES ? new Set(from.all).add(at) : from.all,
        active: `file-${island.files[place]}`,
      }
    }
  }
  return null
}

interface RowProps {
  id: string
  /** 1 for an island, 2 for what it holds. */
  level: 1 | 2
  /** An island's: whether it is open. */
  expanded?: boolean
  /** What it says to a screen reader, if not its text. */
  label?: string
  selected: boolean
  className: string | undefined
  onClick: () => void
  children: ReactNode
}

/**
 * A row of the tree, islands and their files side by side, told apart by their level: pointed
 * at by the tree, never focused (aria-activedescendant).
 */
function Row({ id, level, expanded, label, selected, className, onClick, children }: RowProps) {
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the tree takes the keys for its rows
    <div
      id={id}
      role="treeitem"
      aria-level={level}
      aria-expanded={expanded}
      aria-label={label}
      aria-selected={selected}
      tabIndex={-1}
      className={className}
      // The tree keeps the focus: a press here must not move it before the click.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      {children}
    </div>
  )
}
