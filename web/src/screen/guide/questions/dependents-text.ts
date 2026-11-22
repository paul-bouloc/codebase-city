import { exactCount } from '../../../ui/display/count-format'
import type { Dependent, DependentFilter, DependentSort } from './dependents'

// What the list of dependents says ("City UI · 08b").

const files = (count: number) => `${exactCount(count)} ${count === 1 ? 'file' : 'files'}`

/** "1,880 directly · 4,333 through other files · 3,447 tests", under the title. */
export function dependentsCounts(total: number, direct: number, tests: number): string {
  const through = `${exactCount(direct)} directly · ${exactCount(total - direct)} through other files`
  return tests > 0 ? `${through} · ${exactCount(tests)} ${tests === 1 ? 'test' : 'tests'}` : through
}

/** How each order reads after the count. */
const SORT_WORDS: Record<DependentSort, string> = {
  lines: 'longest first',
  file: 'by path',
  how: 'closest first',
}

/** The column headers, the order each sorts in, and what they say to a screen reader. */
export const SORT_HEADERS: Record<
  DependentSort,
  { label: string; descending: boolean; spoken: string }
> = {
  file: { label: 'FILE', descending: false, spoken: 'Sort by path' },
  how: { label: 'HOW', descending: false, spoken: 'Sort by how close, closest first' },
  lines: { label: 'LINES', descending: true, spoken: 'Sort by lines, longest first' },
}

/** "direct", "outside tests", "direct, outside tests", or nothing: what the switches keep. */
function switchWords(filter: DependentFilter): string | null {
  const words = [filter.direct && 'direct', filter.hideTests && 'outside tests'].filter(Boolean)
  return words.length > 0 ? words.join(', ') : null
}

/**
 * The summary over the list: the count in bold ("1,034 files", or "12 of 1,034" out of the files
 * the switches keep, with a path filter, then "files"), then what keeps them and their order,
 * which an empty list leaves out.
 */
export function dependentsSummary(
  shown: number,
  switched: number,
  filter: DependentFilter,
  sort: DependentSort,
): { count: string; unit: string; detail: string } {
  const filtered = filter.path.trim() !== ''
  const unit = filtered ? (switched === 1 ? 'file' : 'files') : ''
  const words = shown === 0 ? [] : [switchWords(filter), SORT_WORDS[sort]]
  const detail = words
    .filter(Boolean)
    .map((word) => `· ${word}`)
    .join(' ')
  return {
    count: filtered ? `${exactCount(shown)} of ${exactCount(switched)}` : files(shown),
    unit,
    detail,
  }
}

/** "direct", or "via 2": the files between it and the file asked about. */
export function howText(row: Pick<Dependent, 'steps'>): string {
  return row.steps <= 1 ? 'direct' : `via ${exactCount(row.steps - 1)}`
}

/** "1–9 of 6,213", the rows in view, the first from 0; empty without rows. */
export function rowsInView(first: number, last: number, total: number): string {
  if (total === 0) {
    return ''
  }
  return `${exactCount(first + 1)}–${exactCount(Math.min(last, total - 1) + 1)} of ${exactCount(total)}`
}

/**
 * The empty state of a filter that keeps nothing. Without a path, only the switches can keep
 * nothing: every dependent, or every direct one, is a test.
 */
export function noDependentText(filter: DependentFilter): { title: string; detail: string } {
  const path = filter.path.trim()
  const kept = `${filter.direct ? 'direct dependents' : 'dependents'}${filter.hideTests ? ' outside tests' : ''}`
  if (path === '') {
    return {
      title: `No ${filter.direct ? 'direct dependent' : 'dependent'} outside tests.`,
      detail: 'Show all files to see the others.',
    }
  }
  return {
    title: `No dependent matches “${path}”.`,
    detail:
      filter.direct || filter.hideTests
        ? `The filter keeps ${kept}. Clear the filter or show all files.`
        : 'Clear the filter to see every file.',
  }
}

/** "↑ ↓ to move · Enter shows how it reaches nls.ts · Shift+Enter opens the file · Esc back to the answer". */
export function dependentsHelp(name: string): string {
  return `↑ ↓ to move · Enter shows how it reaches ${name} · Shift+Enter opens the file · Esc back to the answer`
}
