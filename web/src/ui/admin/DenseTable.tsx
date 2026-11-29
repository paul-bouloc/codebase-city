// biome-ignore-all lint/a11y/useSemanticElements: a grid with table roles, as the account page's history
// biome-ignore-all lint/a11y/useFocusableInteractive: a static table: its buttons and links take the focus
import type { CSSProperties, ReactNode } from 'react'
import { Button } from '../actions/Button'
import { Icon } from '../brand/Icon'
import { InlineAlert } from '../feedback/InlineAlert'
import { LiveRegion } from '../feedback/LiveRegion'
import { Skeleton } from '../feedback/Skeleton'
import styles from './DenseTable.module.css'
import type { SortDirection, SortState } from './table-sort'

const TEXT = {
  previous: 'Previous',
  next: 'Next',
  tryAgain: 'Try again',
}

export interface DenseColumn<R> {
  key: string
  header: string
  cell: (row: R) => ReactNode
  // A grid track: "minmax(0, 2fr)", "96px".
  width: string
  // Numbers: right-aligned and tabular.
  align?: 'start' | 'end'
  // Sortable when given: the direction a first click sorts in.
  firstSort?: SortDirection
  // The full text of a cell cut at its end. Only such text cells clip their content: a cell that
  // holds a button must not cut its focus ring.
  title?: (row: R) => string
}

export interface DenseTableFooter {
  // "1–10 of 143 today"
  range: string
  hasPrevious: boolean
  hasNext: boolean
  onPrevious: () => void
  onNext: () => void
}

interface DenseTableProps<R> {
  // The table's name, kept while it loads ("Users", not "Loading").
  label: string
  columns: readonly DenseColumn<R>[]
  // The rows of the current page, already sorted and filtered.
  rows: readonly R[]
  rowKey: (row: R) => string
  sort?: SortState | null
  onSort?: (column: string) => void
  selectedKey?: string
  // Loading replaces the rows with skeletons; an error keeps the rows there were.
  status?: 'ready' | 'loading' | 'error'
  // Shown when ready with no rows: why, and how to get out of it.
  empty: { title: string; text: string; action?: ReactNode }
  error?: { title: string; text: string; onRetry: () => void; retrying?: boolean }
  footer?: DenseTableFooter
  skeletonRows?: number
}

// A table on a grid with the ARIA table roles, as the account page's history.
export function DenseTable<R>({
  label,
  columns,
  rows,
  rowKey,
  sort = null,
  onSort,
  selectedKey,
  status = 'ready',
  empty,
  error,
  footer,
  skeletonRows = 5,
}: DenseTableProps<R>) {
  const loading = status === 'loading'
  const isEmpty = status === 'ready' && rows.length === 0
  // Nothing to page through when nothing could be shown: empty, or failed before the first rows.
  const showFooter = loading || rows.length > 0
  const tracks = {
    '--dense-columns': columns.map((column) => column.width).join(' '),
  } as CSSProperties

  return (
    <div className={styles.wrapper}>
      <LiveRegion>
        {status === 'error' && error && (
          <InlineAlert
            tone="error"
            title={error.title}
            action={
              <Button size="sm" loading={error.retrying} onClick={error.onRetry}>
                {TEXT.tryAgain}
              </Button>
            }
          >
            {error.text}
          </InlineAlert>
        )}
      </LiveRegion>

      <div className={styles.frame} style={tracks}>
        <div role="table" aria-label={label} aria-busy={loading || undefined}>
          <div role="rowgroup">
            <div role="row" className={`${styles.row} ${styles.head}`}>
              {columns.map((column) => (
                <HeaderCell
                  key={column.key}
                  column={column}
                  sorted={sort?.column === column.key ? sort.direction : null}
                  onSort={onSort}
                />
              ))}
            </div>
          </div>

          {loading ? (
            <div role="rowgroup" aria-hidden="true">
              {Array.from({ length: skeletonRows }, (_, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: placeholders with nothing else to tell them apart
                <div key={index} className={styles.row}>
                  {columns.map((column) => (
                    <span key={column.key} className={cellClass(column)}>
                      <Skeleton width={column.align === 'end' ? '48px' : '70%'} height="14px" />
                    </span>
                  ))}
                </div>
              ))}
            </div>
          ) : (
            <div role="rowgroup">
              {rows.map((row) => {
                const key = rowKey(row)
                const classes =
                  key === selectedKey ? `${styles.row} ${styles.selected}` : styles.row
                return (
                  <div key={key} role="row" className={classes}>
                    {columns.map((column) => (
                      <span
                        key={column.key}
                        role="cell"
                        className={cellClass(column, column.title !== undefined)}
                        title={column.title ? column.title(row) : undefined}
                      >
                        {column.cell(row)}
                      </span>
                    ))}
                  </div>
                )
              })}
            </div>
          )}
        </div>

        {/* Always there, so that a search emptying the table is announced. */}
        <div role="status">
          {isEmpty && (
            <div className={styles.empty}>
              <p className={styles.emptyTitle}>{empty.title}</p>
              <p className={styles.emptyText}>{empty.text}</p>
              {empty.action}
            </div>
          )}
        </div>
      </div>

      {footer && showFooter && (
        <div className={styles.footer}>
          <span className={styles.range}>{footer.range}</span>
          <span className={styles.pager}>
            {/* Blocked, not disabled: the button that was pressed keeps the focus (C32). */}
            <Button size="sm" blocked={!footer.hasPrevious || loading} onClick={footer.onPrevious}>
              {TEXT.previous}
            </Button>
            <Button size="sm" blocked={!footer.hasNext || loading} onClick={footer.onNext}>
              {TEXT.next}
            </Button>
          </span>
        </div>
      )}
    </div>
  )
}

function cellClass<R>(column: DenseColumn<R>, truncate = false): string {
  return [styles.cell, column.align === 'end' && styles.end, truncate && styles.truncate]
    .filter(Boolean)
    .join(' ')
}

interface HeaderCellProps<R> {
  column: DenseColumn<R>
  sorted: SortDirection | null
  onSort?: (column: string) => void
}

function HeaderCell<R>({ column, sorted, onSort }: HeaderCellProps<R>) {
  if (!column.firstSort || !onSort) {
    return (
      <span role="columnheader" className={cellClass(column, true)}>
        {column.header}
      </span>
    )
  }

  // No label of its own: the header names the column for every cell, `aria-sort` says the rest.
  const icon = sorted === null ? 'swap' : sorted === 'ascending' ? 'chevron-up' : 'chevron-down'
  return (
    <span role="columnheader" aria-sort={sorted ?? 'none'} className={cellClass(column)}>
      <button
        type="button"
        className={sorted ? `${styles.sort} ${styles.sorted}` : styles.sort}
        onClick={() => onSort(column.key)}
      >
        <span className={styles.sortLabel}>{column.header}</span>
        <Icon name={icon} size={14} />
      </button>
    </span>
  )
}
