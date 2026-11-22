// Which rows of a long list of rows of one height a scrolled box shows, and which it draws.

export interface RowWindow {
  /** The first row in view, and the last one wholly in view (−1 without rows). */
  first: number
  last: number
  /** The rows drawn: those in view and `spare` more on each side, `start` included, `end` not. */
  start: number
  end: number
}

/** The rows a box of `height` px, scrolled down by `scrollTop` px, shows of `total` rows. */
export function rowWindow(
  scrollTop: number,
  height: number,
  rowHeight: number,
  total: number,
  spare: number,
): RowWindow {
  if (total === 0) {
    return { first: 0, last: -1, start: 0, end: 0 }
  }
  const top = Math.max(0, scrollTop)
  const first = Math.min(total - 1, Math.floor(top / rowHeight))
  // A box shorter than a row still shows one.
  const whole = Math.floor((top + height) / rowHeight) - 1
  const last = Math.min(total - 1, Math.max(first, whole))
  const below = Math.ceil((top + height) / rowHeight)
  return {
    first,
    last,
    start: Math.max(0, first - spare),
    end: Math.min(total, Math.max(below, first + 1) + spare),
  }
}

/** Where to scroll for row `at` to be wholly in view, moving as little as can be. */
export function scrollToRow(
  at: number,
  scrollTop: number,
  height: number,
  rowHeight: number,
): number {
  const top = at * rowHeight
  if (top < scrollTop) {
    return top
  }
  const bottom = top + rowHeight
  return bottom > scrollTop + height ? bottom - height : scrollTop
}
