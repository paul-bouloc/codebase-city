import type { AnalysisResult } from '../../../data/generated/AnalysisResult'

// The imports that go up the layers, by pair of islands: from an island to one of a higher layer.
// The pairs and their counts are the analyzer's (`links`); the imports of a pair are found again
// in the edges, by the same rule: a barrel's re-exports never go up, since a barrel offers what it
// re-exports rather than depends on it. Of those, the production ones are plain imports and
// re-exports from production code that is not a barrel to production code, the imports the
// layers are read from.

/** The city draws an arc for this many imports of a pair at most, the first of its list. */
export const UPWARD_ARCS = 60

/** One import of a pair that goes up. */
export interface LayerImport {
  /** The importing file. */
  from: number
  /** The imported file, or the imported folder for a language that imports packages (Go). */
  to: { file: number } | { dir: number }
  production: boolean
  /** The importing file is a test. */
  test: boolean
}

/** A pair of islands some imports go up between. */
export interface LayerPair {
  /** Its row of `links`. */
  link: number
  /** The importing island and the imported one, by their rows of `islands`. */
  from: number
  to: number
  fromName: string
  toName: string
  fromLayer: number
  toLayer: number
  /** The imports that go up, and of those, the production ones, as the analyzer counts them. */
  upward: number
  production: number
  /** Those imports: the production ones first, then by the importing file, then the imported. */
  imports: readonly LayerImport[]
  /** Distinct importing files. */
  files: number
  /** Imports from a test. */
  tests: number
}

export interface LayerPairs {
  /** Whether the city's islands stand on two layers or more: without, the question is not asked. */
  layered: boolean
  /** The most imports first. */
  pairs: readonly LayerPair[]
  /** The imports that go up, all pairs together. */
  upward: number
  /** The imports between islands, up or not. */
  imports: number
}

/**
 * The pairs of islands the city's imports go up between, named by their islands, with their
 * imports; `filePaths` and `folderPaths` order them.
 */
export function layerPairs(
  result: AnalysisResult,
  islandNames: readonly string[],
  filePaths: readonly string[],
  folderPaths: readonly string[],
): LayerPairs {
  const { links, islands } = result
  const layers = new Set(islands.layer.filter((layer) => layer !== null && layer !== undefined))
  const pairs: LayerPair[] = []
  const pairAt = new Map<string, LayerPair>()
  links.from.forEach((from, link) => {
    const to = links.to[link] ?? from
    const upward = links.upward[link] ?? 0
    const fromLayer = islands.layer[from]
    const toLayer = islands.layer[to]
    if (
      upward === 0 ||
      fromLayer === null ||
      fromLayer === undefined ||
      toLayer === null ||
      toLayer === undefined
    ) {
      return
    }
    const pair: LayerPair = {
      link,
      from,
      to,
      fromName: islandNames[from] ?? '',
      toName: islandNames[to] ?? '',
      fromLayer,
      toLayer,
      upward,
      production: links.productionUpward[link] ?? 0,
      imports: [],
      files: 0,
      tests: 0,
    }
    pairs.push(pair)
    pairAt.set(`${from}>${to}`, pair)
  })

  const found = new Map<LayerPair, LayerImport[]>()
  if (pairs.length > 0) {
    const { edges, files, dirs } = result
    const production = (file: number) =>
      files.scope[file] === 'source' && files.generated[file] !== true
    const islandOfFile = (file: number) => dirs.island[files.dir[file] ?? -1]
    const productionDirs = packagesInProduction(result)
    edges.from.forEach((from, row) => {
      if (files.barrel[from]) {
        return
      }
      const toFile = edges.to[row]
      const toDir = edges.toDir[row]
      let to: LayerImport['to']
      let toIsland: number | null | undefined
      let toProduction: boolean
      if (toFile !== null && toFile !== undefined) {
        to = { file: toFile }
        toIsland = islandOfFile(toFile)
        toProduction = production(toFile)
      } else if (toDir !== null && toDir !== undefined) {
        to = { dir: toDir }
        toIsland = dirs.island[toDir]
        toProduction = productionDirs.has(toDir)
      } else {
        return
      }
      const pair = pairAt.get(`${islandOfFile(from)}>${toIsland}`)
      if (!pair) {
        return
      }
      const kind = edges.kind[row]
      const imports = found.get(pair) ?? []
      found.set(pair, imports)
      imports.push({
        from,
        to,
        production: production(from) && toProduction && (kind === 'import' || kind === 'reexport'),
        test: files.scope[from] === 'test',
      })
    })
  }
  const target = (each: LayerImport) =>
    'file' in each.to ? (filePaths[each.to.file] ?? '') : (folderPaths[each.to.dir] ?? '')
  for (const [pair, imports] of found) {
    imports.sort(
      (a, b) =>
        Number(b.production) - Number(a.production) ||
        compare(filePaths[a.from] ?? '', filePaths[b.from] ?? '') ||
        compare(target(a), target(b)),
    )
    pair.imports = imports
    pair.files = new Set(imports.map((each) => each.from)).size
    pair.tests = imports.filter((each) => each.test).length
  }

  pairs.sort(
    (a, b) =>
      b.upward - a.upward ||
      b.production - a.production ||
      compare(a.fromName, b.fromName) ||
      compare(a.toName, b.toName) ||
      a.link - b.link,
  )
  return {
    layered: layers.size > 1,
    pairs,
    upward: pairs.reduce((sum, pair) => sum + pair.upward, 0),
    imports: links.imports.reduce((sum, imports) => sum + imports, 0),
  }
}

/** Folders imported as packages that hold production code: one of their own files is. */
function packagesInProduction(result: AnalysisResult): Set<number> {
  const { files } = result
  const found = new Set<number>()
  files.dir.forEach((dir, file) => {
    if (files.scope[file] === 'source' && !files.generated[file]) {
      found.add(dir)
    }
  })
  return found
}

/** By code point: the same order on every machine. */
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}
