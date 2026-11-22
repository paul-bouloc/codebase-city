import { describe, expect, it } from 'vitest'
import { decodeResult } from '../../../data/decode-result'
import type { AnalysisResult } from '../../../data/generated/AnalysisResult'
import type { EdgeKind } from '../../../data/generated/EdgeKind'
import type { Scope } from '../../../data/generated/Scope'
import { type LayerPair, layerPairs } from './layers'
import {
  arcsShown,
  importsSubtitle,
  importsSummary,
  layersSubtitle,
  noUpward,
  pairDetail,
  pairLabel,
  pairsSummary,
  showImports,
} from './layers-text'

// Folders: 0 `/` (no island), 1 `base` (island 0, layer 1), 2 `editor` (island 1, layer 3),
// 3 `pkg` (island 2, layer 2), 4 `docs` (island 3, no layer).
const parent = [null, 0, 0, 0, 0]
const dirIsland = [null, 0, 1, 2, 3]
const NAMES = ['base', 'editor', 'pkg', 'docs']
const FOLDERS = ['/', 'base', 'editor', 'pkg', 'docs']

interface File {
  dir: number
  name: string
  scope?: Scope
  generated?: boolean
  barrel?: boolean
}

interface Edge {
  from: number
  to?: number
  toDir?: number
  kind?: EdgeKind
}

interface Link {
  from: number
  to: number
  imports: number
  upward?: number
  production?: number
  productionUpward?: number
}

function result(
  files: File[],
  edges: Edge[],
  links: Link[],
  layer: (number | null)[] = [1, 3, 2, null],
): AnalysisResult {
  return {
    dirs: { parent, island: dirIsland },
    islands: { dir: [1, 2, 3, 4], layer },
    files: {
      dir: files.map((file) => file.dir),
      name: files.map((file) => file.name),
      scope: files.map((file) => file.scope ?? 'source'),
      generated: files.map((file) => file.generated ?? false),
      barrel: files.map((file) => file.barrel ?? false),
    },
    edges: {
      from: edges.map((edge) => edge.from),
      to: edges.map((edge) => edge.to ?? null),
      toDir: edges.map((edge) => edge.toDir ?? null),
      kind: edges.map((edge) => edge.kind ?? 'import'),
    },
    links: {
      from: links.map((link) => link.from),
      to: links.map((link) => link.to),
      imports: links.map((link) => link.imports),
      upward: links.map((link) => link.upward ?? 0),
      production: links.map((link) => link.production ?? 0),
      productionUpward: links.map((link) => link.productionUpward ?? 0),
    },
  } as unknown as AnalysisResult
}

const pathsOf = (files: File[]) => files.map((file) => `${FOLDERS[file.dir]}/${file.name}`)
const pairsOf = (files: File[], edges: Edge[], links: Link[], layer?: (number | null)[]) =>
  layerPairs(result(files, edges, links, layer), NAMES, pathsOf(files), FOLDERS)

describe('layerPairs', () => {
  it('lists the links that go up, the most imports first, with their islands and layers', () => {
    const pairs = pairsOf(
      [],
      [],
      [
        { from: 0, to: 2, imports: 4, upward: 2, productionUpward: 1 },
        { from: 1, to: 0, imports: 30 },
        { from: 0, to: 1, imports: 9, upward: 9, productionUpward: 6 },
      ],
    )
    expect(pairs.pairs.map(({ fromName, toName, upward }) => [fromName, toName, upward])).toEqual([
      ['base', 'editor', 9],
      ['base', 'pkg', 2],
    ])
    expect(pairs.pairs[0]).toMatchObject({ fromLayer: 1, toLayer: 3, production: 6, link: 2 })
    expect(pairs.upward).toBe(11)
    expect(pairs.imports).toBe(43)
    expect(pairs.layered).toBe(true)
  })

  it('breaks ties by the production imports, then by the islands', () => {
    const pairs = pairsOf(
      [],
      [],
      [
        { from: 2, to: 1, imports: 3, upward: 3, productionUpward: 0 },
        { from: 0, to: 2, imports: 3, upward: 3, productionUpward: 1 },
        { from: 0, to: 1, imports: 3, upward: 3, productionUpward: 1 },
      ],
    )
    expect(pairs.pairs.map(({ fromName, toName }) => `${fromName}>${toName}`)).toEqual([
      'base>editor',
      'base>pkg',
      'pkg>editor',
    ])
  })

  it('finds a city on one layer, or on none, without layers', () => {
    expect(pairsOf([], [], [], [1, 1, null, null]).layered).toBe(false)
    expect(pairsOf([], [], [], [null, null, null, null]).layered).toBe(false)
  })

  it('counts the imports between islands when none goes up', () => {
    const pairs = pairsOf([], [], [{ from: 1, to: 0, imports: 21 }])
    expect(pairs.pairs).toEqual([])
    expect(pairs.upward).toBe(0)
    expect(pairs.imports).toBe(21)
  })

  it('finds the imports of a pair again in the edges, production ones first', () => {
    const files: File[] = [
      { dir: 1, name: 'strings.ts' },
      { dir: 1, name: 'b.test.ts', scope: 'test' },
      { dir: 1, name: 'a.ts' },
      { dir: 2, name: 'editor.ts' },
      { dir: 2, name: 'model.ts' },
    ]
    const edges: Edge[] = [
      { from: 1, to: 3 },
      { from: 2, to: 4 },
      { from: 0, to: 3 },
      { from: 2, to: 3, kind: 'type' },
      // Down: not part of the pair
      { from: 3, to: 0 },
    ]
    const [pair] = pairsOf(files, edges, [
      { from: 0, to: 1, imports: 4, upward: 4, productionUpward: 2 },
    ]).pairs
    const shown = (pair as LayerPair).imports.map((each) => [
      each.from,
      'file' in each.to ? each.to.file : null,
      each.production,
      each.test,
    ])
    expect(shown).toEqual([
      [2, 4, true, false],
      [0, 3, true, false],
      [2, 3, false, false],
      [1, 3, false, true],
    ])
    expect(pair).toMatchObject({ files: 3, tests: 1 })
  })

  it("leaves a barrel's re-exports out, as the analyzer does", () => {
    const files: File[] = [
      { dir: 1, name: 'index.ts', barrel: true },
      { dir: 1, name: 'a.ts' },
      { dir: 2, name: 'editor.ts' },
    ]
    const edges: Edge[] = [
      { from: 0, to: 2, kind: 'reexport' },
      { from: 1, to: 2 },
    ]
    const [pair] = pairsOf(files, edges, [
      { from: 0, to: 1, imports: 2, upward: 1, productionUpward: 1 },
    ]).pairs
    expect(pair?.imports.map((each) => each.from)).toEqual([1])
  })

  it('counts an import into generated code, or from it, out of production', () => {
    const files: File[] = [
      { dir: 1, name: 'a.ts' },
      { dir: 1, name: 'schema.ts', generated: true },
      { dir: 2, name: 'gen.ts', generated: true },
      { dir: 2, name: 'editor.ts' },
    ]
    const edges: Edge[] = [
      { from: 0, to: 2 },
      { from: 1, to: 3 },
      { from: 0, to: 3, kind: 'lazy' },
    ]
    const [pair] = pairsOf(files, edges, [{ from: 0, to: 1, imports: 3, upward: 3 }]).pairs
    expect(pair?.imports.every((each) => !each.production)).toBe(true)
  })

  it('finds an import of a Go package, in production when the package has production code', () => {
    const files: File[] = [
      { dir: 1, name: 'main.go' },
      { dir: 3, name: 'pkg.go' },
      { dir: 3, name: 'pkg_test.go', scope: 'test' },
    ]
    const [pair] = pairsOf(
      files,
      [{ from: 0, toDir: 3 }],
      [{ from: 0, to: 2, imports: 1, upward: 1, productionUpward: 1 }],
    ).pairs
    expect(pair?.imports).toEqual([{ from: 0, to: { dir: 3 }, production: true, test: false }])
  })
})

// The analysis results of development, when they are there: the imports found again come back to
// the analyzer's counts for every pair.
const RESULTS = import.meta.glob<unknown>('../../../../dev/results/*.json', { import: 'default' })

describe('layerPairs on the results of development', () => {
  it.skipIf(Object.keys(RESULTS).length === 0)(
    "finds the analyzer's counts again, under 10 ms",
    async () => {
      for (const [name, load] of Object.entries(RESULTS)) {
        const city = decodeResult(await load())
        const names = city.islands.dir.map(String)
        const paths = city.files.name
        const started = performance.now()
        const { pairs } = layerPairs(city, names, paths, [])
        const spent = performance.now() - started
        for (const pair of pairs) {
          const found = pair.imports.filter((each) => each.production).length
          expect([name, pair.imports.length, found]).toEqual([name, pair.upward, pair.production])
        }
        expect([name, spent < 10]).toEqual([name, true])
      }
    },
    120_000,
  )
})

describe('the words of the answer', () => {
  it('says how many imports go up', () => {
    expect(layersSubtitle(0)).toBe('No import goes up a layer')
    expect(layersSubtitle(1)).toBe('1 import goes up a layer')
    expect(layersSubtitle(1234)).toBe('1,234 imports go up a layer')
    expect(pairsSummary(41, 5)).toEqual({
      count: '41 imports go up a layer',
      rest: ' · 5 pairs of islands, most first',
    })
    expect(pairsSummary(2, 1).rest).toBe(' · 1 pair of islands')
  })

  it('says what a pair holds', () => {
    expect(pairDetail(9, 3)).toBe('9 in production code · from 3 files')
    expect(pairDetail(0, 1)).toBe('0 in production code · from 1 file')
    expect(
      pairLabel({
        fromName: 'base',
        toName: 'editor',
        fromLayer: 1,
        toLayer: 3,
        upward: 12,
        production: 9,
        files: 3,
      }),
    ).toBe('base, layer 1, to editor, layer 3: 12 imports, 9 in production code · from 3 files')
    expect(showImports(12)).toBe('Show the 12 imports')
    expect(showImports(1)).toBe('Show the import')
  })

  it("says what a pair's imports are", () => {
    expect(importsSubtitle(12, 1, 3)).toBe('12 imports going up · layer 1 to layer 3')
    expect(importsSummary(12, 3, 9, 3)).toEqual({
      count: '12 imports from 3 files',
      rest: ' · 9 in production code, 3 in tests',
    })
    expect(importsSummary(1, 1, 1, 0).rest).toBe(' · 1 in production code')
    expect(arcsShown(60, 214)).toBe('60 of 214 shown in the city')
    expect(arcsShown(12, 12)).toBeNull()
  })

  it('says why nothing is listed', () => {
    expect(noUpward(21418)).toEqual({
      title: 'No import goes up a layer.',
      detail: 'All 21,418 imports between islands go down a layer or stay on it.',
    })
    expect(noUpward(1).detail).toBe(
      'The 1 import between islands goes down a layer or stays on it.',
    )
  })
})
