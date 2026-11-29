// Filtering for the admin table controls, apart from the components so the tests need no DOM.

// Case and accents do not count, and the spaces around the query neither.
function fold(text: string): string {
  return (
    text
      .normalize('NFKD')
      // Combining marks only: `\p{Diacritic}` would also take `^` and `` ` `` away.
      .replace(/\p{M}/gu, '')
      .toLowerCase()
  )
}

// Whether any of the texts holds the query. An empty query matches everything.
export function matchesSearch(query: string, ...texts: readonly string[]): boolean {
  const wanted = fold(query.trim())
  return wanted === '' || texts.some((text) => fold(text).includes(wanted))
}

// The status chips: a press adds the value, a second one takes it away. Kept in the order of
// `all` so the result does not depend on the order of the clicks.
export function toggleChip<T>(pressed: readonly T[], value: T, all: readonly T[]): T[] {
  const next = pressed.includes(value)
    ? pressed.filter((item) => item !== value)
    : [...pressed, value]
  return all.filter((item) => next.includes(item))
}

// No chip pressed shows every row: the chips narrow, they never empty the table on their own.
export function passesChips<T>(pressed: readonly T[], value: T): boolean {
  return pressed.length === 0 || pressed.includes(value)
}
