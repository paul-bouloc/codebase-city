import { describe, expect, it } from 'vitest'
import type { AnalysisResult } from '../../../data/generated/AnalysisResult'
import type { EdgeKind } from '../../../data/generated/EdgeKind'
import type { Scope } from '../../../data/generated/Scope'
import { isolatedList, nameInIsland } from './isolated'
import { isolatedKey, isolatedRows, rowId, SHOWN_FILES } from './isolated-rows'
import {
  fileLines,
  islandLabel,
  isolatedSubtitle,
  isolatedSummary,
  showMore,
} from './isolated-text'

// Folders: 0 `/` (no island of its own), 1 `src` (island 0), 2 `build` (island 1), 3 `pkg` (island 2).
const parent = [null, 0, 0, 0]
const dirIsland = [null, 0, 1, 2]
const NAMES = ['src', 'build', 'pkg']
const FOLDERS = ['src', 'build', 'pkg']

interface File {
  dir?: number
  name: string
  lines?: number
  scope?: Scope
  generated?: boolean
  language?: 'TypeScript' | 'Go' | 'CSS'
}

interface Edge {
  from: number
  to?: number
  toDir?: number
  kind?: EdgeKind
}

const LANGUAGES = ['TypeScript', 'Go', 'CSS']

function result(files: File[], edges: Edge[] = []): AnalysisResult {
  return {
    languages: LANGUAGES,
    dirs: { parent, island: dirIsland },
    files: {
      dir: files.map((file) => file.dir ?? 1),
      name: files.map((file) => file.name),
      lines: files.map((file) => file.lines ?? 10),
      scope: files.map((file) => file.scope ?? 'source'),
      generated: files.map((file) => file.generated ?? false),
      language: files.map((file) => LANGUAGES.indexOf(file.language ?? 'TypeScript')),
    },
    edges: {
      from: edges.map((edge) => edge.from),
      to: edges.map((edge) => edge.to ?? null),
      toDir: edges.map((edge) => edge.toDir ?? null),
      kind: edges.map((edge) => edge.kind ?? 'import'),
    },
  } as unknown as AnalysisResult
}

const isolated = (files: File[], edges: Edge[] = []) =>
  isolatedList(result(files, edges), NAMES, FOLDERS).islands.flatMap((island) => island.files)

describe('isolatedList', () => {
  it('keeps the files nothing imports and that import nothing', () => {
    const files: File[] = [{ name: 'a.ts' }, { name: 'b.ts' }, { name: 'alone.ts' }]
    expect(isolated(files, [{ from: 0, to: 1 }])).toEqual([2])
  })

  it('counts an import from a test: the file it imports is not isolated', () => {
    const files: File[] = [{ name: 'used.ts' }, { name: 'used.test.ts', scope: 'test' }]
    expect(isolated(files, [{ from: 1, to: 0 }])).toEqual([])
  })

  it('counts an import of types alone', () => {
    const files: File[] = [{ name: 'types.ts' }, { name: 'user.ts' }]
    expect(isolated(files, [{ from: 1, to: 0, kind: 'type' }])).toEqual([])
  })

  it("counts a Go package's import for each of its files", () => {
    const files: File[] = [
      { dir: 3, name: 'a.go', language: 'Go' },
      { dir: 3, name: 'b.go', language: 'Go' },
      { dir: 1, name: 'main.go', language: 'Go' },
    ]
    expect(isolated(files, [{ from: 2, toDir: 3 }])).toEqual([])
  })

  it('links the files of a Go package when one of them is', () => {
    const files: File[] = [
      { dir: 3, name: 'main.go', language: 'Go' },
      { dir: 3, name: 'flags.go', language: 'Go' },
      { dir: 1, name: 'util.go', language: 'Go' },
      // Not Go: a package-mate's link says nothing of it
      { dir: 3, name: 'tool.ts' },
    ]
    expect(isolated(files, [{ from: 0, to: 2 }])).toEqual([3])
  })

  it('leaves a file that imports only outside packages isolated', () => {
    // An outside package is no edge of the result.
    expect(isolated([{ name: 'script.ts' }])).toEqual([0])
  })

  it('leaves out generated files, tests, fixtures and configuration', () => {
    const files: File[] = [
      { name: 'schema.ts', generated: true },
      { name: 'a.test.ts', scope: 'test' },
      { name: 'data.ts', scope: 'fixture' },
      { name: 'vite.config.ts', scope: 'config' },
      { dir: 2, name: 'gulpfile.js', scope: 'build' },
      { name: 'demo.ts', scope: 'example' },
    ]
    // One file on each island: by name
    expect(isolated(files)).toEqual([4, 5])
  })

  it('leaves out type declarations', () => {
    const files: File[] = [
      { name: 'vscode.d.ts' },
      { name: 'module.d.mts' },
      { name: 'legacy.d.cts' },
      { name: 'd.ts' },
    ]
    expect(isolated(files)).toEqual([3])
  })

  it('leaves out the files of a language the analysis does not read', () => {
    expect(isolated([{ name: 'style.css', language: 'CSS' }])).toEqual([])
  })

  it('groups by island, the one with the most first, longest files first in each', () => {
    const list = isolatedList(
      result([
        { dir: 1, name: 'short.ts', lines: 5 },
        { dir: 2, name: 'one.js', lines: 400, scope: 'build' },
        { dir: 1, name: 'long.ts', lines: 90 },
        { dir: 2, name: 'two.js', lines: 400, scope: 'build' },
        { dir: 1, name: 'mid.ts', lines: 30 },
      ]),
      NAMES,
      FOLDERS,
    )
    expect(list.files).toBe(5)
    expect(list.lines).toBe(925)
    expect(list.islands).toEqual([
      { island: 0, name: 'src', folder: 'src', files: [2, 4, 0] },
      // Of the same length, by name
      { island: 1, name: 'build', folder: 'build', files: [1, 3] },
    ])
  })

  it('finds nothing in a city where every file is linked', () => {
    const list = isolatedList(
      result([{ name: 'a.ts' }, { name: 'b.ts' }], [{ from: 0, to: 1 }]),
      NAMES,
      FOLDERS,
    )
    expect(list).toEqual({ files: 0, lines: 0, islands: [] })
  })
})

describe('nameInIsland', () => {
  it("names a file from its island's folder", () => {
    expect(nameInIsland('build/npm/preinstall.js', 'build')).toEqual({
      name: 'npm/preinstall.js',
      folder: 'build/',
    })
    expect(nameInIsland('gulpfile.js', '/')).toEqual({ name: 'gulpfile.js', folder: '' })
  })
})

describe('isolatedRows', () => {
  const list = isolatedList(
    result([
      ...Array.from({ length: 8 }, (_, at) => ({ dir: 1, name: `s${at}.ts`, lines: 100 - at })),
      { dir: 2, name: 'b.js', scope: 'build' as const },
    ]),
    NAMES,
    FOLDERS,
  )

  it('shows the first files of an open island, then a link to the rest', () => {
    const rows = isolatedRows(list, new Set([0]), new Set())
    expect(rows.map(rowId)).toEqual([
      'island-0',
      ...[0, 1, 2, 3, 4].map((file) => `file-${file}`),
      'more-0',
      'island-1',
    ])
    expect(rows[SHOWN_FILES + 1]).toEqual({ kind: 'more', island: 0, more: 3 })
  })

  it('shows every file once the rest is asked for', () => {
    const rows = isolatedRows(list, new Set([0]), new Set([0]))
    expect(rows).toHaveLength(1 + 8 + 1)
    expect(rows.some((row) => row.kind === 'more')).toBe(false)
  })

  it('shows only the islands while none is open', () => {
    expect(isolatedRows(list, new Set(), new Set()).map(rowId)).toEqual(['island-0', 'island-1'])
  })
})

describe('isolatedKey', () => {
  const list = isolatedList(
    result([
      { dir: 1, name: 'a.ts', lines: 20 },
      { dir: 1, name: 'b.ts', lines: 10 },
      { dir: 2, name: 'c.js', scope: 'build' },
    ]),
    NAMES,
    FOLDERS,
  )
  const open = new Set([0])
  // island-0, file-0, file-1, island-1
  const rows = isolatedRows(list, open, new Set())

  it('moves through islands and files, within the rows', () => {
    expect(isolatedKey('ArrowDown', rows, null, open)).toEqual({ kind: 'move', to: 0 })
    expect(isolatedKey('ArrowDown', rows, 2, open)).toEqual({ kind: 'move', to: 3 })
    expect(isolatedKey('ArrowDown', rows, 3, open)).toEqual({ kind: 'none' })
    expect(isolatedKey('ArrowUp', rows, 1, open)).toEqual({ kind: 'move', to: 0 })
    expect(isolatedKey('End', rows, 0, open)).toEqual({ kind: 'move', to: 3 })
    expect(isolatedKey('Home', rows, 3, open)).toEqual({ kind: 'move', to: 0 })
  })

  it('opens a closed island with →, and goes into an open one', () => {
    expect(isolatedKey('ArrowRight', rows, 3, open)).toEqual({ kind: 'open', island: 1 })
    expect(isolatedKey('ArrowRight', rows, 0, open)).toEqual({ kind: 'move', to: 1 })
    expect(isolatedKey('ArrowRight', rows, 1, open)).toEqual({ kind: 'none' })
  })

  it('closes an island with ←, from its row or one of its files', () => {
    expect(isolatedKey('ArrowLeft', rows, 0, open)).toEqual({ kind: 'close', island: 0, to: 0 })
    expect(isolatedKey('ArrowLeft', rows, 2, open)).toEqual({ kind: 'close', island: 0, to: 0 })
    expect(isolatedKey('ArrowLeft', rows, 3, open)).toEqual({ kind: 'none' })
  })

  it('selects a file with Enter, and opens or closes an island', () => {
    expect(isolatedKey('Enter', rows, 1, open)).toEqual({ kind: 'select', file: 0 })
    expect(isolatedKey('Enter', rows, 0, open)).toEqual({ kind: 'close', island: 0, to: 0 })
    expect(isolatedKey('Enter', rows, 3, open)).toEqual({ kind: 'open', island: 1 })
    expect(isolatedKey('Enter', rows, null, open)).toEqual({ kind: 'none' })
  })

  it('shows the rest of an island with Enter on its link', () => {
    const many = isolatedList(
      result(Array.from({ length: 7 }, (_, at) => ({ dir: 1, name: `f${at}.ts` }))),
      NAMES,
      FOLDERS,
    )
    const shown = isolatedRows(many, open, new Set())
    expect(isolatedKey('Enter', shown, shown.length - 1, open)).toEqual({ kind: 'more', island: 0 })
  })

  it('takes Space, which would start the tour, and leaves other keys alone', () => {
    expect(isolatedKey(' ', rows, 1, open)).toEqual({ kind: 'none' })
    expect(isolatedKey('a', rows, 1, open)).toBeNull()
  })
})

describe('isolated texts', () => {
  it('counts the files in the question line', () => {
    expect(isolatedSubtitle(0)).toBe('No isolated files')
    expect(isolatedSubtitle(1)).toBe('1 file nothing imports and that imports nothing')
    expect(isolatedSubtitle(1204)).toBe('1,204 files nothing imports and that import nothing')
  })

  it('sums them up', () => {
    expect(isolatedSummary(61, 5412)).toEqual({
      files: '61 isolated files',
      lines: ' · 5,412 lines',
      rest: ' · by island, most first',
    })
    expect(isolatedSummary(1, 1).files).toBe('1 isolated file')
  })

  it("says a file's lines, the link to the rest, and an island to a screen reader", () => {
    expect(fileLines(212)).toBe('212 lines')
    expect(showMore(18, 'build')).toBe('Show 18 more in build')
    expect(islandLabel('build', 23)).toBe('build, 23 isolated files')
  })
})
