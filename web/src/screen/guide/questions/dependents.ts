import type { ResultIndex } from '../../result-index'
import type { Impact } from './impact'

// The list of the files that depend on one: how far each stands from it, sorted and filtered.

/** A file that depends on the one asked about. */
export interface Dependent {
  file: number
  path: string
  /** Imports from it to the file asked about, along the shortest way: 1 when it imports it. */
  steps: number
  lines: number
  test: boolean
}

/** The order of the list: by lines (the longest first), by path, or by how (the closest first). */
export type DependentSort = 'lines' | 'file' | 'how'

/** The sorts in the order `S` and the column headers go through them. */
export const DEPENDENT_SORTS: readonly DependentSort[] = ['lines', 'file', 'how']

export interface DependentFilter {
  /** Only the files that import it themselves. */
  direct: boolean
  hideTests: boolean
  /** Kept when the path holds it, whatever the case; empty keeps every file. */
  path: string
}

export const NO_FILTER: DependentFilter = { direct: false, hideTests: false, path: '' }

/** Every dependent, as the impact found them, with how many imports away each stands. */
export interface Dependents {
  file: number
  rows: readonly Dependent[]
  /** Each row's path in lower case, for the filter: worked out once, not at each key typed. */
  lowerPaths: readonly string[]
  /** Of those, the ones that import it themselves, and the tests. */
  direct: number
  tests: number
  /** The rows' positions in each order, the filters left aside: worked out the first time asked. */
  order: (sort: DependentSort) => readonly number[]
}

/**
 * The dependents of an impact, each with its distance: a walk back along the importers, level by
 * level, the one the impact took, so the files are the same.
 */
export function dependentsOf(index: ResultIndex, impact: Impact): Dependents {
  const { importers, filePaths } = index
  const { lines, scope } = index.result.files
  const steps = new Int32Array(filePaths.length).fill(-1)
  steps[impact.file] = 0
  const queue = new Int32Array(filePaths.length)
  let length = 1
  queue[0] = impact.file
  for (let at = 0; at < length; at++) {
    const file = queue[at] ?? 0
    const next = (steps[file] ?? 0) + 1
    for (const importer of importers[file] ?? []) {
      if ((steps[importer] ?? 0) < 0) {
        steps[importer] = next
        queue[length++] = importer
      }
    }
  }

  let direct = 0
  let tests = 0
  const rows = impact.dependents.map((file) => {
    const row = {
      file,
      path: filePaths[file] ?? '',
      steps: steps[file] ?? 0,
      lines: lines[file] ?? 0,
      test: scope[file] === 'test',
    }
    direct += row.steps === 1 ? 1 : 0
    tests += row.test ? 1 : 0
    return row
  })

  const orders = new Map<DependentSort, readonly number[]>()
  const order = (sort: DependentSort) => {
    let found = orders.get(sort)
    if (!found) {
      found = sortedRows(rows, sort)
      orders.set(sort, found)
    }
    return found
  }
  const lowerPaths = rows.map((row) => row.path.toLowerCase())
  return { file: impact.file, rows, lowerPaths, direct, tests, order }
}

/** Paths compare by their code points: the same order on every machine, and quick. */
function byPath(a: Dependent, b: Dependent): number {
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0
}

const COMPARE: Record<DependentSort, (a: Dependent, b: Dependent) => number> = {
  lines: (a, b) => b.lines - a.lines || byPath(a, b),
  file: byPath,
  how: (a, b) => a.steps - b.steps || byPath(a, b),
}

/** The positions of the rows in this order. */
export function sortedRows(rows: readonly Dependent[], sort: DependentSort): number[] {
  const compare = COMPARE[sort]
  return rows.map((_, at) => at).sort((a, b) => compare(rows[a] as Dependent, rows[b] as Dependent))
}

/** The sort after this one, round the three. */
export function nextSort(sort: DependentSort): DependentSort {
  const at = DEPENDENT_SORTS.indexOf(sort)
  return DEPENDENT_SORTS[(at + 1) % DEPENDENT_SORTS.length] ?? 'lines'
}

/** Whether a row passes the switches, the path left aside. */
export function passesSwitches(row: Dependent, filter: DependentFilter): boolean {
  return (!filter.direct || row.steps === 1) && (!filter.hideTests || !row.test)
}

/** What the list shows: the rows the filter keeps, in order, by position in `rows`. */
export interface DependentList {
  shown: readonly number[]
  /** The rows the switches keep, before the path filter: "0 of 1,034". */
  switched: number
}

export function listDependents(
  dependents: Dependents,
  filter: DependentFilter,
  sort: DependentSort,
): DependentList {
  const { rows, lowerPaths } = dependents
  const needle = filter.path.trim().toLowerCase()
  const shown: number[] = []
  let switched = 0
  for (const at of dependents.order(sort)) {
    const row = rows[at] as Dependent
    if (!passesSwitches(row, filter)) {
      continue
    }
    switched++
    if (needle === '' || (lowerPaths[at] ?? '').includes(needle)) {
      shown.push(at)
    }
  }
  return { shown, switched }
}
