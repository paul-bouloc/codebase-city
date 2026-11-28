import {
  forwardRef,
  type KeyboardEvent,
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
import styles from './LayersPanel.module.css'
import { type LayerImport, type LayerPair, type LayerPairs, UPWARD_ARCS } from './layers'
import {
  arcsShown,
  IMPORTS_HELP,
  importsSubtitle,
  importsSummary,
  LAYERS_QUESTION,
  noUpward,
  PAIRS_HELP,
  pairDetail,
  pairLabel,
  pairsSummary,
  showAllImports,
  showImports,
} from './layers-text'
import { QuestionPanel } from './QuestionPanel'
import { startKey } from './start'

/** A pair's imports listed: this many show until the rest are asked for. */
export const SHOWN_IMPORTS = 8

const TEXT = {
  pairs: 'Pairs of islands, most imports first',
  imports: 'Imports going up',
  back: 'Back to questions',
  backToPairs: 'Back to the pairs',
  test: 'test',
}

interface LayersPanelProps {
  layers: LayerPairs
  /** The pair on show, by its place in the list. */
  chosen: number | null
  /** Its imports are listed. */
  listed: boolean
  /** Every file's path, by file. */
  filePaths: readonly string[]
  /** Every folder's path, by folder. */
  folderPaths: readonly string[]
  /** The rows' box: the focus goes there as the answer opens. */
  listRef: RefObject<HTMLDivElement | null>
  /** A pair made the active one: the city follows it. */
  onChoose: (pair: number) => void
  /** A pair's imports listed, or back to the pairs. */
  onList: (pair: number, listed: boolean) => void
  /** Enter, or a click, on an import: flies to the importing file and selects it. */
  onOpen: (path: string) => void
  onBack: () => void
  onCollapse: () => void
}

/**
 * The answer to "What breaks the layers?": the pairs of islands imports go up between, the
 * most first, or the imports of one of them.
 */
export const LayersPanel = forwardRef<HTMLHeadingElement, LayersPanelProps>(function LayersPanel(
  { layers, chosen, listed, listRef, onList, ...rest },
  titleRef,
) {
  const pair = chosen === null ? undefined : layers.pairs[chosen]
  // From one list to the other, the focus goes on to the rows that come.
  const shownList = useRef(listed)
  useEffect(() => {
    if (shownList.current !== listed) {
      shownList.current = listed
      listRef.current?.focus({ preventScroll: true })
    }
  }, [listed, listRef])
  if (listed && pair && chosen !== null) {
    return (
      <PairImports
        key={pair.link}
        ref={titleRef}
        pair={pair}
        listRef={listRef}
        filePaths={rest.filePaths}
        folderPaths={rest.folderPaths}
        onOpen={rest.onOpen}
        onBack={() => onList(chosen, false)}
        onCollapse={rest.onCollapse}
      />
    )
  }
  return (
    <Pairs
      ref={titleRef}
      layers={layers}
      chosen={chosen}
      listRef={listRef}
      onChoose={rest.onChoose}
      onList={(at) => onList(at, true)}
      onBack={rest.onBack}
      onCollapse={rest.onCollapse}
    />
  )
})

interface PairsProps {
  layers: LayerPairs
  chosen: number | null
  listRef: RefObject<HTMLDivElement | null>
  onChoose: (pair: number) => void
  onList: (pair: number) => void
  onBack: () => void
  onCollapse: () => void
}

/** The pairs, one of them active, and the button that lists its imports. */
const Pairs = forwardRef<HTMLHeadingElement, PairsProps>(function Pairs(
  { layers, chosen, listRef, onChoose, onList, onBack, onCollapse },
  titleRef,
) {
  const id = useId()
  const { pairs } = layers
  const optionId = (at: number) => `${id}-pair-${at}`

  // The active row stays in view as the keys go through the list.
  useEffect(() => {
    if (chosen !== null) {
      document.getElementById(`${id}-pair-${chosen}`)?.scrollIntoView?.({ block: 'nearest' })
    }
  }, [id, chosen])

  // Keys faster than renders each go on from the row the one before asked for.
  const asked = useRef(chosen)
  asked.current = chosen
  const handleKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const action = startKey(event.key, asked.current, pairs.length)
    if (action === null || event.metaKey || event.ctrlKey || event.altKey) {
      return
    }
    event.preventDefault()
    if (action.kind === 'move') {
      asked.current = action.to
      onChoose(action.to)
    } else if (action.kind === 'open') {
      onList(action.row)
    }
  }

  const empty = noUpward(layers.imports)
  const summary = pairsSummary(layers.upward, pairs.length)
  const pair = chosen === null ? undefined : pairs[chosen]
  return (
    <QuestionPanel
      ref={titleRef}
      title={LAYERS_QUESTION.title}
      subtitle={LAYERS_QUESTION.subtitle}
      onBack={onBack}
      onCollapse={onCollapse}
    >
      {pairs.length === 0 ? (
        <>
          <div role="status" className={styles.empty}>
            <Icon name="check" size={18} />
            <span className={styles.emptyWords}>
              <b className={styles.emptyTitle}>{empty.title}</b>
              <span className={styles.emptyDetail}>{empty.detail}</span>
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
            <b>{summary.count}</b>
            <span className={styles.rest}>{summary.rest}</span>
          </p>
          <ScrollArea
            ref={listRef}
            role="listbox"
            tabIndex={0}
            aria-label={TEXT.pairs}
            aria-describedby={`${id}-help`}
            aria-activedescendant={chosen === null ? undefined : optionId(chosen)}
            className={styles.scroll}
            viewportClassName={styles.list}
            onKeyDown={handleKey}
          >
            {pairs.map((each, at) => (
              <PairRow
                key={each.link}
                id={optionId(at)}
                pair={each}
                active={at === chosen}
                onClick={() => {
                  listRef.current?.focus({ preventScroll: true })
                  asked.current = at
                  onChoose(at)
                }}
              />
            ))}
          </ScrollArea>
          {pair && chosen !== null && (
            <div className={styles.actions}>
              <Button variant="secondary" onClick={() => onList(chosen)}>
                {showImports(pair.upward)}
              </Button>
            </div>
          )}
          <p id={`${id}-help`} className={styles.help}>
            {PAIRS_HELP}
          </p>
        </>
      )}
    </QuestionPanel>
  )
})

interface PairRowProps {
  id: string
  pair: LayerPair
  active: boolean
  onClick: () => void
}

/** A pair: its Coral bar, its islands and their layers, what it holds, and its count. */
function PairRow({ id, pair, active, onClick }: PairRowProps) {
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the listbox takes the keys for its rows
    <div
      id={id}
      role="option"
      aria-selected={active}
      aria-label={pairLabel(pair)}
      // Pointed at by the listbox, never focused (aria-activedescendant).
      tabIndex={-1}
      className={active ? `${styles.pair} ${styles.active}` : styles.pair}
      // The listbox keeps the focus: a press here must not move it before the click.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      <span className={styles.bar} aria-hidden="true" />
      <span className={styles.words} aria-hidden="true">
        <span className={styles.islands}>
          <span className={styles.island}>{pair.fromName}</span>
          <span className={styles.layer}>L{pair.fromLayer}</span>
          <span className={styles.arrow}>→</span>
          <span className={styles.island}>{pair.toName}</span>
          <span className={styles.layer}>L{pair.toLayer}</span>
        </span>
        <span className={styles.detail}>{pairDetail(pair.production, pair.files)}</span>
      </span>
      <span className={styles.count} aria-hidden="true">
        {exactCount(pair.upward)}
      </span>
    </div>
  )
}

interface PairImportsProps {
  pair: LayerPair
  listRef: RefObject<HTMLDivElement | null>
  filePaths: readonly string[]
  folderPaths: readonly string[]
  onOpen: (path: string) => void
  onBack: () => void
  onCollapse: () => void
}

/** The imports of a pair, from the importing file to what it imports, one of them active. */
const PairImports = forwardRef<HTMLHeadingElement, PairImportsProps>(function PairImports(
  { pair, listRef, filePaths, folderPaths, onOpen, onBack, onCollapse },
  titleRef,
) {
  const id = useId()
  const [all, setAll] = useState(false)
  const [active, setActive] = useState<number | null>(0)
  const count = pair.imports.length
  const shown = all ? pair.imports : pair.imports.slice(0, SHOWN_IMPORTS)
  // "Show all" is the row after the imports, while it is there.
  const rows = shown.length + (shown.length < count ? 1 : 0)
  const optionId = (at: number) => `${id}-import-${at}`

  useEffect(() => {
    if (active !== null) {
      document.getElementById(`${id}-import-${active}`)?.scrollIntoView?.({ block: 'nearest' })
    }
  }, [id, active])

  const pathOf = (each: LayerImport) => filePaths[each.from] ?? ''
  const showAll = () => {
    setAll(true)
    // The first import it brought takes its place.
    setActive(SHOWN_IMPORTS)
  }
  const act = (at: number) => {
    const each = shown[at]
    if (each) {
      onOpen(pathOf(each))
    } else {
      showAll()
    }
  }

  const asked = useRef(active)
  asked.current = active
  const handleKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const action = startKey(event.key, asked.current, rows)
    if (action === null || event.metaKey || event.ctrlKey || event.altKey) {
      return
    }
    event.preventDefault()
    if (action.kind === 'move') {
      asked.current = action.to
      setActive(action.to)
    } else if (action.kind === 'open') {
      act(action.row)
    }
  }

  const summary = importsSummary(count, pair.files, pair.production, pair.tests)
  const drawn = arcsShown(Math.min(count, UPWARD_ARCS), count)
  return (
    <QuestionPanel
      ref={titleRef}
      title={
        <>
          {pair.fromName} <span className={styles.arrow}>→</span> {pair.toName}
        </>
      }
      subtitle={importsSubtitle(count, pair.fromLayer, pair.toLayer)}
      onBack={onBack}
      backLabel={TEXT.backToPairs}
      onCollapse={onCollapse}
    >
      <p className={styles.summary}>
        <b>{summary.count}</b>
        <span className={styles.rest}>{summary.rest}</span>
      </p>
      <ScrollArea
        ref={listRef}
        role="listbox"
        tabIndex={0}
        aria-label={TEXT.imports}
        aria-describedby={`${id}-help`}
        aria-activedescendant={active === null ? undefined : optionId(active)}
        className={styles.scroll}
        viewportClassName={styles.list}
        onKeyDown={handleKey}
      >
        {shown.map((each, at) => {
          const from = pathOf(each)
          const to =
            'file' in each.to
              ? (filePaths[each.to.file] ?? '')
              : `${folderPaths[each.to.dir] ?? ''}/`
          return (
            // biome-ignore lint/a11y/useKeyWithClickEvents: the listbox takes the keys for its rows
            <div
              key={`${each.from}>${'file' in each.to ? `f${each.to.file}` : `d${each.to.dir}`}`}
              id={optionId(at)}
              role="option"
              aria-selected={at === active}
              aria-label={`${from} imports ${to}${each.test ? `, ${TEXT.test}` : ''}`}
              tabIndex={-1}
              className={at === active ? `${styles.import} ${styles.active}` : styles.import}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                listRef.current?.focus({ preventScroll: true })
                setActive(at)
                onOpen(from)
              }}
            >
              <ImportGlyph />
              <span className={styles.paths} aria-hidden="true">
                <Path path={from} strong />
                <Path path={to} />
              </span>
              {each.test && (
                <span className={styles.chip} aria-hidden="true">
                  {TEXT.test}
                </span>
              )}
            </div>
          )
        })}
        {shown.length < count && (
          // biome-ignore lint/a11y/useKeyWithClickEvents: the listbox takes the keys for its rows
          <div
            id={optionId(shown.length)}
            role="option"
            aria-selected={active === shown.length}
            tabIndex={-1}
            className={
              active === shown.length ? `${styles.more} ${styles.moreActive}` : styles.more
            }
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              listRef.current?.focus({ preventScroll: true })
              showAll()
            }}
          >
            {showAllImports(count)}
          </div>
        )}
      </ScrollArea>
      {drawn && <p className={styles.note}>{drawn}</p>}
      <p id={`${id}-help`} className={styles.help}>
        {IMPORTS_HELP}
      </p>
    </QuestionPanel>
  )
})

/** A path that gives way from its start: the file's name stays in view. */
function Path({ path, strong = false }: { path: string; strong?: boolean }) {
  return (
    <span className={strong ? `${styles.path} ${styles.from}` : styles.path} title={path}>
      <span className={styles.pathText}>{path}</span>
    </span>
  )
}

/** From the importing file, an ink dot, down a line to a Coral arrow at what it imports. */
function ImportGlyph() {
  return (
    <svg className={styles.glyph} width="14" height="34" viewBox="0 0 14 34" aria-hidden="true">
      <circle cx="7" cy="7" r="2.5" className={styles.glyphDot} />
      <path d="M7 11 V25" className={styles.glyphLine} />
      <path d="M3.5 22.5 L7 26.5 L10.5 22.5" className={styles.glyphArrow} />
    </svg>
  )
}
