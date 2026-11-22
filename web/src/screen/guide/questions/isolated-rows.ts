import type { IsolatedList } from './isolated'

// The rows of the isolated files, as the panel lists them, and what a key does on them: islands
// open or not, five files of an open island, then a link to the rest of them.

/** An open island shows this many of its files, until the rest of them are asked for. */
export const SHOWN_FILES = 5

/** A row, its island by its place in the list. */
export type IsolatedRow =
  | { kind: 'island'; island: number }
  | { kind: 'file'; island: number; file: number }
  /** "Show 18 more in build". */
  | { kind: 'more'; island: number; more: number }

/** What a key does on the rows. */
export type IsolatedKey =
  /** The active row moves to this one. */
  | { kind: 'move'; to: number }
  /** The island opens; its row stays active. */
  | { kind: 'open'; island: number }
  /** The island closes; its row becomes the active one. */
  | { kind: 'close'; island: number; to: number }
  /** The rest of the island's files are shown; the first of them takes the link's place. */
  | { kind: 'more'; island: number }
  /** The file is selected, and the camera flies to it. */
  | { kind: 'select'; file: number }
  /** Space, which would start the tour: taken, and nothing done. */
  | { kind: 'none' }

/** The rows, `open` the islands open and `all` those showing all their files. */
export function isolatedRows(
  list: IsolatedList,
  open: ReadonlySet<number>,
  all: ReadonlySet<number>,
): IsolatedRow[] {
  const rows: IsolatedRow[] = []
  list.islands.forEach((each, island) => {
    rows.push({ kind: 'island', island })
    if (!open.has(island)) {
      return
    }
    const shown = all.has(island) ? each.files : each.files.slice(0, SHOWN_FILES)
    for (const file of shown) {
      rows.push({ kind: 'file', island, file })
    }
    if (shown.length < each.files.length) {
      rows.push({ kind: 'more', island, more: each.files.length - shown.length })
    }
  })
  return rows
}

/** A row's key, the same whatever opens or closes around it. */
export function rowId(row: IsolatedRow): string {
  return row.kind === 'file' ? `file-${row.file}` : `${row.kind}-${row.island}`
}

/**
 * The key pressed on the rows, `active` the active one if any, `open` the islands open; null
 * for a key the rows leave alone.
 */
export function isolatedKey(
  key: string,
  rows: readonly IsolatedRow[],
  active: number | null,
  open: ReadonlySet<number>,
): IsolatedKey | null {
  const row = active === null ? undefined : rows[active]
  const to = (at: number): IsolatedKey => {
    const kept = Math.max(0, Math.min(rows.length - 1, at))
    return rows.length === 0 || kept === active ? { kind: 'none' } : { kind: 'move', to: kept }
  }
  switch (key) {
    case 'ArrowDown':
      return to(active === null ? 0 : active + 1)
    case 'ArrowUp':
      return to(active === null ? 0 : active - 1)
    case 'Home':
      return to(0)
    case 'End':
      return to(rows.length - 1)
    case 'ArrowRight':
      // An open island goes on to its first file, as a tree does.
      if (row?.kind !== 'island' || active === null) {
        return { kind: 'none' }
      }
      return open.has(row.island) ? to(active + 1) : { kind: 'open', island: row.island }
    case 'ArrowLeft': {
      if (!row || (row.kind === 'island' && !open.has(row.island))) {
        return { kind: 'none' }
      }
      const at = rows.findIndex((each) => each.kind === 'island' && each.island === row.island)
      return { kind: 'close', island: row.island, to: at }
    }
    case 'Enter':
      switch (row?.kind) {
        case 'file':
          return { kind: 'select', file: row.file }
        case 'more':
          return { kind: 'more', island: row.island }
        case 'island':
          return open.has(row.island)
            ? { kind: 'close', island: row.island, to: active ?? 0 }
            : { kind: 'open', island: row.island }
        default:
          return { kind: 'none' }
      }
    case ' ':
      return { kind: 'none' }
    default:
      return null
  }
}
