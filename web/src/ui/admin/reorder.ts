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

// What a key does to the focused item: nothing (not one of the list's keys), stay (already at that
// end; the key is still the list's), or a move to a new place.
export type KeyMove = { kind: 'ignore' } | { kind: 'stay' } | { kind: 'move'; to: number }

export function keyMove(key: string, index: number, count: number): KeyMove {
  let to: number
  switch (key) {
    case 'ArrowUp':
      to = Math.max(index - 1, 0)
      break
    case 'ArrowDown':
      to = Math.min(index + 1, count - 1)
      break
    case 'Home':
      to = 0
      break
    case 'End':
      to = count - 1
      break
    default:
      return { kind: 'ignore' }
  }
  return to === index ? { kind: 'stay' } : { kind: 'move', to }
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
