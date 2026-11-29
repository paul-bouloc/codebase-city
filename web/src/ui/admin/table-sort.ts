// Sorting and paging of an admin table, apart from the component so the tests need no DOM.

export type SortDirection = 'ascending' | 'descending'

export interface SortState<K extends string = string> {
  column: K
  direction: SortDirection
}

// A click on the sorted column turns it around; a click on another one sorts by it, starting
// with the direction that column reads best in (the newest or the largest first, usually).
export function nextSort<K extends string>(
  current: SortState<K> | null,
  column: K,
  firstDirection: SortDirection = 'ascending',
): SortState<K> {
  if (current?.column === column) {
    return {
      column,
      direction: current.direction === 'ascending' ? 'descending' : 'ascending',
    }
  }
  return { column, direction: firstDirection }
}

export type SortValue = string | number | null | undefined

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

// Missing values (and NaN, which compares with nothing) go last in both directions; ties keep
// their order.
export function sortRows<R>(
  rows: readonly R[],
  sortValue: (row: R) => SortValue,
  direction: SortDirection,
): R[] {
  const sign = direction === 'ascending' ? 1 : -1
  return rows
    .map((row, index) => ({ row, index, value: sortValue(row) }))
    .sort((a, b) => {
      const aMissing = isMissing(a.value)
      const bMissing = isMissing(b.value)
      if (aMissing || bMissing) {
        return aMissing === bMissing ? a.index - b.index : aMissing ? 1 : -1
      }
      const order =
        typeof a.value === 'number' && typeof b.value === 'number'
          ? a.value - b.value
          : collator.compare(String(a.value), String(b.value))
      return order === 0 ? a.index - b.index : sign * order
    })
    .map(({ row }) => row)
}

function isMissing(value: SortValue): boolean {
  return value === null || value === undefined || Number.isNaN(value)
}

export interface Page {
  // Zero-based, clamped to the pages that exist.
  index: number
  // The rows shown, as a half-open range [start, end).
  start: number
  end: number
  hasPrevious: boolean
  hasNext: boolean
}

// A size under one counts as one, and an index that is not a number as the first page.
export function pageOf(total: number, index: number, size: number): Page {
  size = Math.max(1, Math.floor(size) || 1)
  index = Number.isFinite(index) ? index : 0
  const last = Math.max(0, Math.ceil(total / size) - 1)
  const clamped = Math.min(Math.max(0, Math.floor(index)), last)
  const start = Math.min(clamped * size, total)
  const end = Math.min(start + size, total)
  return { index: clamped, start, end, hasPrevious: clamped > 0, hasNext: clamped < last }
}

const count = new Intl.NumberFormat('en')

// "1–10 of 143 today"; "0 of 0" for an empty table. `scope` follows the total ("today").
export function rangeLabel(page: Page, total: number, scope?: string): string {
  const range = total === 0 ? '0' : `${count.format(page.start + 1)}–${count.format(page.end)}`
  const label = `${range} of ${count.format(total)}`
  return scope ? `${label} ${scope}` : label
}
