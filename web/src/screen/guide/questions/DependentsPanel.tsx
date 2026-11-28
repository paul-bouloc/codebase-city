import {
  forwardRef,
  type KeyboardEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { Button } from '../../../ui/actions/Button'
import { Kbd } from '../../../ui/actions/Kbd'
import { Icon } from '../../../ui/brand/Icon'
import { exactCount } from '../../../ui/display/count-format'
import { rowWindow, scrollToRow } from '../../../ui/display/row-window'
import { ScrollArea } from '../../../ui/display/ScrollArea'
import styles from './DependentsPanel.module.css'
import {
  type Dependent,
  type DependentFilter,
  type DependentSort,
  type Dependents,
  listDependents,
  NO_FILTER,
  nextSort,
} from './dependents'
import { panelKey, rowKey } from './dependents-keys'
import {
  dependentsCounts,
  dependentsHelp,
  dependentsSummary,
  howText,
  noDependentText,
  rowsInView,
  SORT_HEADERS,
} from './dependents-text'
import { QuestionPanel } from './QuestionPanel'

const TEXT = {
  title: 'Files that depend on',
  back: 'Back to the answer',
  filter: 'Filter by path',
  which: 'Which dependents',
  all: 'All',
  direct: 'Direct',
  hideTests: 'Hide tests',
  list: 'Dependents',
  test: 'test',
  more: 'scroll for more',
  clearFilter: 'Clear filter',
  showAll: (count: number) => `Show all ${exactCount(count)}`,
}

/** In px: two lines of text, the name and its folder. */
const ROW_HEIGHT = 46
/** Rows drawn past each edge of the box, for a quick scroll to find them there. */
const SPARE_ROWS = 6
/** The count is read out once typing pauses this long, in ms, not at each key. */
const SAID_AFTER = 500

interface View {
  top: number
  height: number
}

/**
 * Scrolls the box by code, and tells the rows to draw at once: the scroll event comes a frame
 * later, and a long jump would show an empty box, its active row undrawn, until then.
 */
function scrollBox(element: HTMLElement, top: number, setView: (view: View) => void): void {
  element.scrollTop = top
  setView({ top: element.scrollTop, height: element.clientHeight })
}

interface DependentsPanelProps {
  /** The name of the file asked about. */
  name: string
  dependents: Dependents
  /** The active row, by path. */
  pick: string | null
  /** A row made active, or none; `chain` shows how it reaches the file. */
  onPick: (path: string | null, chain?: boolean) => void
  /** Shift+Enter: the file's sheet, which ends the impact. */
  onOpen: (path: string) => void
  onBack: () => void
}

/**
 * Every file that depends on the one asked about: sorted, filtered, gone through
 * with the keys; only the rows in view are drawn.
 */
export const DependentsPanel = forwardRef<HTMLHeadingElement, DependentsPanelProps>(
  function DependentsPanel({ name, dependents, pick, onPick, onOpen, onBack }, titleRef) {
    const id = useId()
    const [sort, setSort] = useState<DependentSort>('lines')
    const [filter, setFilter] = useState<DependentFilter>(NO_FILTER)
    const list = useMemo(() => listDependents(dependents, filter, sort), [dependents, filter, sort])
    const { rows } = dependents
    const { shown } = list
    const active = useMemo(
      () => (pick === null ? -1 : shown.findIndex((at) => rows[at]?.path === pick)),
      [shown, rows, pick],
    )

    const box = useRef<HTMLDivElement>(null)
    const field = useRef<HTMLInputElement>(null)
    const [view, setView] = useState<View>({ top: 0, height: 9 * ROW_HEIGHT })
    const empty = shown.length === 0
    // The buttons of an empty list go with it: the focus goes to the rows that come back.
    const focusRows = useRef(false)
    // The box changes height with the window; it goes with an empty list, and comes back.
    useLayoutEffect(() => {
      const element = box.current
      if (empty || !element) {
        return
      }
      if (focusRows.current) {
        focusRows.current = false
        element.focus({ preventScroll: true })
      }
      const measure = () => setView({ top: element.scrollTop, height: element.clientHeight })
      const resize = new ResizeObserver(measure)
      resize.observe(element)
      measure()
      return () => resize.disconnect()
    }, [empty])

    const scrollTo = (at: number) => {
      const element = box.current
      if (element) {
        const top = scrollToRow(at, element.scrollTop, element.clientHeight, ROW_HEIGHT)
        scrollBox(element, top, setView)
      }
    }
    // A new order or filter keeps the active row if it is still listed, in view, or takes the
    // first, from the top.
    const kept = useRef(list)
    useLayoutEffect(() => {
      if (kept.current === list) {
        return
      }
      kept.current = list
      if (active < 0) {
        const first = list.shown[0]
        const path = first === undefined ? null : (dependents.rows[first]?.path ?? null)
        if (path !== pick) {
          onPick(path)
        }
      }
      const element = box.current
      if (element) {
        const top = active < 0 ? 0 : scrollToRow(active, 0, element.clientHeight, ROW_HEIGHT)
        scrollBox(element, top, setView)
      }
    }, [list, active, dependents, pick, onPick])

    // The list opens on its first row, the focus in it, for the keys to go through it.
    // biome-ignore lint/correctness/useExhaustiveDependencies: once, as the list opens
    useEffect(() => {
      box.current?.focus({ preventScroll: true })
      if (active >= 0) {
        scrollTo(active)
      } else {
        const first = shown[0]
        onPick(first === undefined ? null : (rows[first]?.path ?? null))
      }
    }, [])

    const rowAt = (at: number): Dependent | undefined => rows[shown[at] ?? -1]
    const move = (at: number) => {
      const to = Math.max(0, Math.min(shown.length - 1, at))
      const row = rowAt(to)
      if (row) {
        onPick(row.path)
        scrollTo(to)
      }
    }
    const relist = (nextFilter: DependentFilter, nextOrder: DependentSort) => {
      setFilter(nextFilter)
      setSort(nextOrder)
    }
    const refilter = (change: Partial<DependentFilter>) => relist({ ...filter, ...change }, sort)
    const resort = (next: DependentSort) => {
      if (next !== sort) {
        relist(filter, next)
      }
    }

    const handleListKey = (event: KeyboardEvent<HTMLDivElement>) => {
      const page = Math.floor(view.height / ROW_HEIGHT)
      const action = rowKey(event.key, event.shiftKey, active, shown.length, page)
      const row = rowAt(active)
      if (action === null || event.metaKey || event.ctrlKey || event.altKey) {
        return
      }
      event.preventDefault()
      if (action.kind === 'move') {
        move(action.to)
      } else if (action.kind === 'chain' && row) {
        onPick(row.path, true)
      } else if (action.kind === 'open' && row) {
        onOpen(row.path)
      } else if (action.kind === 'back') {
        onBack()
      }
    }

    // Anywhere in the panel. The keys taken go no further: not to the search, the camera or the
    // screen's own Esc.
    const handlePanelKey = (event: KeyboardEvent<HTMLElement>) => {
      if (event.defaultPrevented) {
        return
      }
      const action = panelKey(event.key, {
        modified: event.metaKey || event.ctrlKey || event.altKey,
        repeat: event.repeat,
        inFilter: event.target === field.current,
        filterTyped: filter.path !== '',
      })
      if (action === null) {
        return
      }
      event.preventDefault()
      if (action === 'clear') {
        refilter({ path: '' })
      } else if (action === 'back') {
        onBack()
      } else if (action === 'filter') {
        field.current?.focus()
        field.current?.select()
      } else if (action === 'sort') {
        resort(nextSort(sort))
      }
    }

    const inView = rowWindow(view.top, view.height, ROW_HEIGHT, shown.length, SPARE_ROWS)
    const drawn = []
    for (let at = inView.start; at < inView.end; at++) {
      const row = rowAt(at)
      if (row) {
        drawn.push({ at, row })
      }
    }
    const optionId = (at: number) => `${id}-row-${at}`
    const activeDrawn = active >= inView.start && active < inView.end
    const summary = dependentsSummary(shown.length, list.switched, filter, sort)
    const summaryText = [summary.count, summary.unit, summary.detail].filter(Boolean).join(' ')
    const [said, setSaid] = useState(summaryText)
    useEffect(() => {
      const timer = window.setTimeout(() => setSaid(summaryText), SAID_AFTER)
      return () => window.clearTimeout(timer)
    }, [summaryText])
    const nothing = noDependentText(filter)
    const switched = filter.direct || filter.hideTests

    return (
      <QuestionPanel
        ref={titleRef}
        title={
          <>
            {TEXT.title} <code className={styles.target}>{name}</code>
          </>
        }
        subtitle={dependentsCounts(rows.length, dependents.direct, dependents.tests)}
        onBack={onBack}
        backLabel={TEXT.back}
        onKeyDown={handlePanelKey}
      >
        <div className={styles.filters}>
          <label className={styles.field}>
            <Icon name="search" size={16} />
            <input
              ref={field}
              className={styles.input}
              type="search"
              aria-label={TEXT.filter}
              placeholder={TEXT.filter}
              value={filter.path}
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => refilter({ path: event.target.value })}
            />
            {filter.path === '' && <Kbd>/</Kbd>}
          </label>
          <div className={styles.switches}>
            <div role="radiogroup" aria-label={TEXT.which} className={styles.segments}>
              {[
                { direct: false, label: TEXT.all },
                { direct: true, label: TEXT.direct },
              ].map((option) => (
                <label key={option.label} className={styles.segment}>
                  <input
                    type="radio"
                    className="visually-hidden"
                    name={`${id}-which`}
                    checked={filter.direct === option.direct}
                    onChange={() => refilter({ direct: option.direct })}
                  />
                  {option.label}
                </label>
              ))}
            </div>
            {dependents.tests > 0 && (
              <label className={styles.check}>
                <input
                  type="checkbox"
                  className="visually-hidden"
                  checked={filter.hideTests}
                  onChange={(event) => refilter({ hideTests: event.target.checked })}
                />
                <span className={styles.box} aria-hidden="true">
                  <Icon name="check" size={14} />
                </span>
                {TEXT.hideTests}
              </label>
            )}
          </div>
        </div>
        <p className={styles.summary}>
          <b className={styles.count}>{summary.count}</b>
          {summary.unit && ` ${summary.unit}`}
          {summary.detail && <span className={styles.detail}> {summary.detail}</span>}
        </p>
        <span className="visually-hidden" aria-live="polite">
          {said === summaryText ? said : ''}
        </span>
        {empty ? (
          <>
            <div role="status" className={styles.empty}>
              <Icon name="search" size={18} />
              <span className={styles.emptyWords}>
                <b className={styles.emptyTitle}>{nothing.title}</b>
                <span className={styles.emptyDetail}>{nothing.detail}</span>
              </span>
            </div>
            <div className={styles.emptyActions}>
              {filter.path !== '' && (
                <Button
                  onClick={() => {
                    refilter({ path: '' })
                    field.current?.focus()
                  }}
                >
                  {TEXT.clearFilter}
                </Button>
              )}
              {switched && (
                <Button
                  variant="ghost"
                  onClick={() => {
                    focusRows.current = true
                    relist(NO_FILTER, sort)
                  }}
                >
                  {TEXT.showAll(rows.length)}
                </Button>
              )}
            </div>
          </>
        ) : (
          <>
            <div className={styles.headers}>
              {(['file', 'how', 'lines'] as const).map((column) => {
                const header = SORT_HEADERS[column]
                const on = column === sort
                return (
                  <button
                    key={column}
                    type="button"
                    className={
                      column === 'lines' ? `${styles.header} ${styles.right}` : styles.header
                    }
                    aria-label={header.spoken}
                    aria-pressed={on}
                    onClick={() => resort(column)}
                  >
                    {header.label}
                    {on && (header.descending ? ' ↓' : ' ↑')}
                  </button>
                )
              })}
            </div>
            <ScrollArea
              ref={box}
              role="listbox"
              aria-describedby={`${id}-help`}
              tabIndex={0}
              aria-label={TEXT.list}
              aria-activedescendant={activeDrawn ? optionId(active) : undefined}
              className={styles.scroll}
              viewportClassName={styles.list}
              onKeyDown={handleListKey}
              onScroll={(event) =>
                setView({
                  top: event.currentTarget.scrollTop,
                  height: event.currentTarget.clientHeight,
                })
              }
            >
              <div className={styles.rows} style={{ height: shown.length * ROW_HEIGHT }}>
                {drawn.map(({ at, row }) => (
                  <DependentRow
                    key={row.file}
                    id={optionId(at)}
                    row={row}
                    top={at * ROW_HEIGHT}
                    position={at + 1}
                    count={shown.length}
                    active={at === active}
                    onClick={() => {
                      box.current?.focus({ preventScroll: true })
                      onPick(row.path, true)
                      scrollTo(at)
                    }}
                  />
                ))}
              </div>
            </ScrollArea>
            <div className={styles.counter}>
              <span>{rowsInView(inView.first, inView.last, shown.length)}</span>
              {inView.last < shown.length - 1 && <span>{TEXT.more}</span>}
            </div>
            <p id={`${id}-help`} className={styles.help}>
              {dependentsHelp(name)}
            </p>
          </>
        )}
      </QuestionPanel>
    )
  },
)

interface DependentRowProps {
  id: string
  row: Dependent
  top: number
  position: number
  count: number
  active: boolean
  onClick: () => void
}

/** A dependent: its name and folder, how it reaches the file, whether it is a test, its lines. */
function DependentRow({ id, row, top, position, count, active, onClick }: DependentRowProps) {
  const slash = row.path.lastIndexOf('/')
  const name = row.path.slice(slash + 1)
  const folder = slash < 0 ? '' : row.path.slice(0, slash + 1)
  const direct = row.steps <= 1
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the listbox takes the keys for its rows
    <div
      id={id}
      role="option"
      aria-selected={active}
      aria-posinset={position}
      aria-setsize={count}
      // Pointed at by the listbox, never focused (aria-activedescendant).
      tabIndex={-1}
      className={active ? `${styles.row} ${styles.active}` : styles.row}
      style={{ transform: `translateY(${top}px)` }}
      // The listbox keeps the focus: a press here must not move it before the click.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      <span className={styles.where}>
        <span className={styles.name}>{name}</span>
        {folder && (
          <span className={styles.folder}>
            <span className={styles.folderText}>{folder}</span>
          </span>
        )}
      </span>
      <span className={styles.chips}>
        <span className={direct ? `${styles.chip} ${styles.direct}` : styles.chip}>
          {howText(row)}
        </span>
        {row.test && <span className={`${styles.chip} ${styles.test}`}>{TEXT.test}</span>}
      </span>
      <span className={styles.lines}>{exactCount(row.lines)}</span>
    </div>
  )
}
