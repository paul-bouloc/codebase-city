import { describe, expect, it } from 'vitest'
import type { ResultIndex } from '../../result-index'
import {
  type DependentFilter,
  type DependentSort,
  dependentsOf,
  listDependents,
  NO_FILTER,
  nextSort,
} from './dependents'
import {
  dependentsCounts,
  dependentsSummary,
  howText,
  noDependentText,
  rowsInView,
} from './dependents-text'
import { impactOf } from './impact'

/** A city of files whose importers, lines and scopes are written by hand, on no island. */
function city(importers: number[][], lines: number[], tests: number[] = []): ResultIndex {
  return {
    importers,
    filePaths: importers.map((_, file) => `src/${file % 2 === 0 ? 'even' : 'Odd'}/f${file}.ts`),
    islandOfFile: () => null,
    result: {
      files: {
        lines,
        scope: importers.map((_, file) => (tests.includes(file) ? 'test' : 'source')),
      },
    },
  } as unknown as ResultIndex
}

function dependents(index: ResultIndex, file: number) {
  return dependentsOf(index, impactOf({ index, islandNames: [], islandFiles: [] }, file))
}

/** The files the list shows, in order. */
function files(index: ResultIndex, filter: DependentFilter, sort: DependentSort = 'lines') {
  const list = dependents(index, 0)
  return listDependents(list, filter, sort).shown.map((at) => list.rows[at]?.file)
}

// 0 ← 1 ← 2 ← 3, and 4 imports 0 and 2; 5 imports nothing; 3 and 4 are tests.
//          lines:  0   1    2   3   4   5
const LINES = [10, 300, 50, 50, 900, 1]
const chain = city([[1, 4], [2], [3, 4], [], [], []], LINES, [3, 4])

describe('dependentsOf', () => {
  it('counts the imports from each dependent to the file, along the shortest way', () => {
    const list = dependents(chain, 0)
    const steps = Object.fromEntries(list.rows.map((row) => [row.file, row.steps]))
    expect(steps).toEqual({ 1: 1, 2: 2, 3: 3, 4: 1 })
  })

  it('counts the direct ones and the tests, as the impact does', () => {
    const list = dependents(chain, 0)
    expect(list.direct).toBe(2)
    expect(list.tests).toBe(2)
  })

  it('takes the shortest way round a cycle', () => {
    // 0 ← 1 ← 2 ← 0: 2 is two imports away, not more.
    const loop = city([[1], [2], [0]], [1, 1, 1])
    const steps = dependents(loop, 0).rows.map((row) => [row.file, row.steps])
    expect(steps).toEqual([
      [1, 1],
      [2, 2],
    ])
  })
})

describe('listDependents', () => {
  it('puts the longest first by default, a tie by path', () => {
    expect(files(chain, NO_FILTER)).toEqual([4, 1, 3, 2])
  })

  it('sorts by path, by code points', () => {
    expect(files(chain, NO_FILTER, 'file')).toEqual([1, 3, 2, 4])
  })

  it('sorts by how: direct first, then by steps, a tie by path', () => {
    expect(files(chain, NO_FILTER, 'how')).toEqual([1, 4, 2, 3])
  })

  it('keeps the direct ones, the files outside tests, or both', () => {
    expect(files(chain, { ...NO_FILTER, direct: true })).toEqual([4, 1])
    expect(files(chain, { ...NO_FILTER, hideTests: true })).toEqual([1, 2])
    expect(files(chain, { ...NO_FILTER, direct: true, hideTests: true })).toEqual([1])
  })

  it('keeps the paths that hold the filter, whatever the case, and counts the files it chose from', () => {
    const list = dependents(chain, 0)
    const filtered = listDependents(
      list,
      { ...NO_FILTER, hideTests: true, path: ' odd/ ' },
      'lines',
    )
    expect(filtered.shown.map((at) => list.rows[at]?.file)).toEqual([1])
    expect(filtered.switched).toBe(2)
  })

  it('goes round the three sorts', () => {
    expect([nextSort('lines'), nextSort('file'), nextSort('how')]).toEqual(['file', 'how', 'lines'])
  })
})

describe('dependents text', () => {
  it('counts the direct ones, the others, then the tests', () => {
    expect(dependentsCounts(6213, 1880, 3447)).toBe(
      '1,880 directly · 4,333 through other files · 3,447 tests',
    )
    expect(dependentsCounts(3, 3, 0)).toBe('3 directly · 0 through other files')
    expect(dependentsCounts(2, 1, 1)).toBe('1 directly · 1 through other files · 1 test')
  })

  it('sums up the list as the filter leaves it', () => {
    expect(dependentsSummary(6213, 6213, NO_FILTER, 'lines')).toEqual({
      count: '6,213 files',
      unit: '',
      detail: '· longest first',
    })
    expect(
      dependentsSummary(1034, 1034, { ...NO_FILTER, direct: true, hideTests: true }, 'lines'),
    ).toEqual({ count: '1,034 files', unit: '', detail: '· direct, outside tests · longest first' })
    expect(dependentsSummary(12, 1034, { ...NO_FILTER, path: 'pty' }, 'how')).toEqual({
      count: '12 of 1,034',
      unit: 'files',
      detail: '· closest first',
    })
    expect(dependentsSummary(1, 1, NO_FILTER, 'file').count).toBe('1 file')
  })

  it('leaves out the order of an empty list', () => {
    expect(
      dependentsSummary(0, 1034, { direct: true, hideTests: true, path: 'pty' }, 'lines'),
    ).toEqual({ count: '0 of 1,034', unit: 'files', detail: '' })
  })

  it('says how a file reaches the one asked about', () => {
    expect(howText({ steps: 1 })).toBe('direct')
    expect(howText({ steps: 3 })).toBe('via 2')
  })

  it('counts the rows in view', () => {
    expect(rowsInView(0, 8, 6213)).toBe('1–9 of 6,213')
    expect(rowsInView(0, 8, 4)).toBe('1–4 of 4')
    expect(rowsInView(0, 8, 0)).toBe('')
  })

  it('says why the list is empty, and what brings files back', () => {
    expect(noDependentText({ direct: true, hideTests: true, path: 'terminal/node/pty' })).toEqual({
      title: 'No dependent matches “terminal/node/pty”.',
      detail:
        'The filter keeps direct dependents outside tests. Clear the filter or show all files.',
    })
    expect(noDependentText({ ...NO_FILTER, path: 'x' }).detail).toBe(
      'Clear the filter to see every file.',
    )
    expect(noDependentText({ ...NO_FILTER, hideTests: true }).title).toBe(
      'No dependent outside tests.',
    )
  })
})
