// The arithmetic of a list put in order by hand: with the keyboard, the buttons or a drag.

export function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
  const moved = items[from]
  if (moved === undefined || from === to) {
    return [...items]
  }
  const rest = items.filter((_, index) => index !== from)
  rest.splice(Math.min(Math.max(to, 0), rest.length), 0, moved)
  return rest
}

// The place a key sends the focused item to, which may be where it is already (first, last), or
// null when the key is not one of the list's.
export function keyTarget(key: string, index: number, count: number): number | null {
  switch (key) {
    case 'ArrowUp':
      return Math.max(index - 1, 0)
    case 'ArrowDown':
      return Math.min(index + 1, count - 1)
    case 'Home':
      return 0
    case 'End':
      return count - 1
    default:
      return null
  }
}

// Where a dragged item lands: one place per `pitch` (an item and the gap after it) moved.
export function dragTarget(from: number, dy: number, pitch: number, count: number): number {
  if (pitch <= 0 || count === 0) {
    return from
  }
  return Math.min(Math.max(from + Math.round(dy / pitch), 0), count - 1)
}

// How far another item slides to make room while one is dragged from `from` towards `to`.
export function dragShift(index: number, from: number, to: number, pitch: number): number {
  if (from < to && index > from && index <= to) {
    return -pitch
  }
  if (to < from && index >= to && index < from) {
    return pitch
  }
  return 0
}
