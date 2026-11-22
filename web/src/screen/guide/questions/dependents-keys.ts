// What a key does in the list of dependents ("City UI · 08b").

/** A key pressed on the rows. */
export type RowKey =
  /** The active row moves to this one, kept within the list. */
  | { kind: 'move'; to: number }
  /** Enter: how the active row reaches the file, in the city. */
  | { kind: 'chain' }
  /** Shift+Enter: the active row's sheet, which ends the impact. */
  | { kind: 'open' }
  /** ←: back to the impact's answer. */
  | { kind: 'back' }
  /** Space, which would start the tour: taken, and nothing done. */
  | { kind: 'none' }

/**
 * The key pressed on the rows, `active` the active row (−1 for none) of `count`, `page` rows in
 * view; null for a key the rows leave alone.
 */
export function rowKey(
  key: string,
  shift: boolean,
  active: number,
  count: number,
  page: number,
): RowKey | null {
  const from = Math.max(active, 0)
  // A key that leaves the active row where it is does nothing: the way on show stays.
  const to = (at: number): RowKey => {
    const kept = Math.max(0, Math.min(count - 1, at))
    return count === 0 || kept === active ? { kind: 'none' } : { kind: 'move', to: kept }
  }
  switch (key) {
    case 'ArrowDown':
      return to(active < 0 ? 0 : from + 1)
    case 'ArrowUp':
      return to(from - 1)
    case 'Home':
      return to(0)
    case 'End':
      return to(count - 1)
    case 'PageDown':
      return to(from + Math.max(1, page - 1))
    case 'PageUp':
      return to(from - Math.max(1, page - 1))
    case 'Enter':
      return active < 0 ? { kind: 'none' } : { kind: shift ? 'open' : 'chain' }
    case 'ArrowLeft':
      return { kind: 'back' }
    case ' ':
      return { kind: 'none' }
    default:
      return null
  }
}

/** A key pressed anywhere in the panel, after the rows had theirs; `none` is taken, and ignored. */
export type PanelKey = 'back' | 'clear' | 'filter' | 'sort' | 'none'

/** Where a key is pressed in the panel, and how. */
export interface PanelKeyState {
  /** With ⌘, Ctrl or Alt. */
  modified: boolean
  /** Held down, sent again. */
  repeat: boolean
  /** The focus in the filter, and text typed in it. */
  inFilter: boolean
  filterTyped: boolean
}

/**
 * Esc goes back to the answer, the filter's text cleared first when the focus is in it; `/` goes
 * to the filter and `S` to the next order, unless one is typing in it. The switches are inputs
 * too, but nothing is typed there. A key with ⌘, Ctrl or Alt is left alone; `S` held down sorts
 * once.
 */
export function panelKey(
  key: string,
  { modified, repeat, inFilter, filterTyped }: PanelKeyState,
): PanelKey | null {
  if (modified) {
    return null
  }
  if (key === 'Escape') {
    return inFilter && filterTyped ? 'clear' : 'back'
  }
  if (inFilter) {
    return null
  }
  if (key === '/') {
    return 'filter'
  }
  if (key === 's' || key === 'S') {
    return repeat ? 'none' : 'sort'
  }
  return null
}
