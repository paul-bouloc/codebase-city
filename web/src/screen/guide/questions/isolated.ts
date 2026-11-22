import { ANALYZED_LANGUAGES } from '../../../city/world/from-result'
import type { AnalysisResult } from '../../../data/generated/AnalysisResult'
import type { Scope } from '../../../data/generated/Scope'

// The code files nothing imports and that import nothing, by island: an import of a type, or one
// from a test, links a file like any other, and a Go package's import links each of its files.
// The files of a Go package use one another without imports: one of them linked links them all.
// Imports of outside packages do not count.

/** Files that are not counted: their links say nothing of the code's own. */
const LEFT_OUT: ReadonlySet<Scope> = new Set(['test', 'fixture', 'config'])

/** Type declarations: ambient, nothing imports them by design. */
const DECLARATION = /\.d\.[cm]?ts$/

export interface IsolatedIsland {
  /** Its row of `islands`. */
  island: number
  name: string
  /** Its folder's path, `/` for the root. */
  folder: string
  /** Its isolated files, the longest first. */
  files: readonly number[]
}

export interface IsolatedList {
  /** How many files are isolated. */
  files: number
  /** Their lines, all together. */
  lines: number
  /** The islands holding some, the one with the most first. */
  islands: readonly IsolatedIsland[]
}

/** The isolated files of a city, its islands named and found by these, by island. */
export function isolatedList(
  result: AnalysisResult,
  islandNames: readonly string[],
  islandFolders: readonly string[],
): IsolatedList {
  const { files, dirs, edges, languages } = result
  const count = files.dir.length
  const linked = new Uint8Array(count)
  // A Go import names a package: each of its own files is imported.
  const filesIn: number[][] = dirs.parent.map(() => [])
  files.dir.forEach((dir, file) => {
    filesIn[dir]?.push(file)
  })
  edges.from.forEach((from, row) => {
    linked[from] = 1
    const to = edges.to[row]
    const toDir = edges.toDir[row]
    if (to !== null && to !== undefined) {
      linked[to] = 1
    } else if (toDir !== null && toDir !== undefined) {
      for (const file of filesIn[toDir] ?? []) {
        linked[file] = 1
      }
    }
  })
  const go = languages.indexOf('Go')
  for (const held of filesIn) {
    const inPackage = held.filter((file) => files.language[file] === go)
    if (go >= 0 && inPackage.some((file) => linked[file])) {
      for (const file of inPackage) {
        linked[file] = 1
      }
    }
  }

  const byIsland = new Map<number, number[]>()
  let lines = 0
  let found = 0
  for (let file = 0; file < count; file++) {
    const scope = files.scope[file]
    const island = dirs.island[files.dir[file] ?? -1]
    if (
      linked[file] ||
      files.generated[file] ||
      DECLARATION.test(files.name[file] ?? '') ||
      scope === undefined ||
      LEFT_OUT.has(scope) ||
      !ANALYZED_LANGUAGES.has(languages[files.language[file] ?? -1] ?? '') ||
      island === null ||
      island === undefined
    ) {
      continue
    }
    const held = byIsland.get(island)
    if (held) {
      held.push(file)
    } else {
      byIsland.set(island, [file])
    }
    lines += files.lines[file] ?? 0
    found++
  }

  const lengthOf = (file: number) => files.lines[file] ?? 0
  const name = (file: number) => files.name[file] ?? ''
  const islands = [...byIsland]
    .map(([island, held]) => ({
      island,
      name: islandNames[island] ?? '',
      folder: islandFolders[island] ?? '/',
      files: held.sort(
        (a, b) => lengthOf(b) - lengthOf(a) || name(a).localeCompare(name(b)) || a - b,
      ),
    }))
    .sort(
      (a, b) =>
        b.files.length - a.files.length || a.name.localeCompare(b.name) || a.island - b.island,
    )
  return { files: found, lines, islands }
}

/**
 * A file's name in its island's list, from the island's folder, and that folder as the row shows
 * it: `npm/preinstall.js` in `build/`; a file of the root island has no folder.
 */
export function nameInIsland(path: string, folder: string): { name: string; folder: string } {
  if (folder === '/' || !path.startsWith(`${folder}/`)) {
    return { name: path, folder: '' }
  }
  return { name: path.slice(folder.length + 1), folder: `${folder}/` }
}
