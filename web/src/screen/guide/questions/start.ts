import type { EntryReason } from '../../../data/generated/EntryReason'
import type { Target } from '../../../guide/guide-view'
import type { ResultIndex } from '../../result-index'

// Where to start reading a city: its entry points, then its conductors, as the analysis ranked
// them. Entry points a manifest declares come before those found in the code.

/** The tool a script runs with, read from the lockfile next to it or above. */
export type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun'

/** Lockfiles and what writes them, the one kept first when a folder has several. */
const LOCKFILES: readonly [string, PackageManager][] = [
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['bun.lock', 'bun'],
  ['bun.lockb', 'bun'],
  ['package-lock.json', 'npm'],
  ['npm-shrinkwrap.json', 'npm'],
]

/** Reasons a manifest gives: they come first. */
const MANIFEST: ReadonlySet<EntryReason> = new Set([
  'packageMain',
  'packageBin',
  'packageScript',
  'pyprojectScript',
  'setupCfgScript',
])

interface StartRowBase {
  /** The file, or the Go package's folder, by path. */
  path: string
  /** The path is a folder's. */
  folder: boolean
  /** What the city puts forward for it. */
  target: Target
}

export interface EntryRow extends StartRowBase {
  kind: 'entry'
  /** Its strongest reason. */
  reason: EntryReason
  /** The command that reason gives, if any. */
  command: string | null
  /** For a script, what runs it. */
  manager: PackageManager
}

export interface ConductorRow extends StartRowBase {
  kind: 'conductor'
  /** The production files it depends on, directly or not. */
  dependencies: number
}

export type StartRow = EntryRow | ConductorRow

export interface StartList {
  entries: readonly EntryRow[]
  conductors: readonly ConductorRow[]
}

/** The city's entry points, those of the manifests first, then its conductors, the biggest first. */
export function startList(index: ResultIndex): StartList {
  const { result } = index
  const { entries, conductors } = result.roles
  const managers = lockfileManagers(index)
  const pnpm = result.workspaces.some((workspace) => workspace.kind === 'pnpm')
  const at = (file: number | null, dir: number | null) => {
    const path =
      file !== null ? index.filePaths[file] : dir !== null ? index.folderPaths[dir] : null
    return path === undefined || path === null
      ? null
      : { path, folder: file === null, target: [file, dir] as Target }
  }

  const entryRows = entries.reasons.flatMap((reasons, row): EntryRow[] => {
    const file = entries.file[row] ?? null
    const dir = entries.dir[row] ?? null
    const found = at(file, dir)
    const reason = reasons[0]
    if (!found || reason === undefined) {
      return []
    }
    const from = file !== null ? (result.files.dir[file] ?? 0) : (dir ?? 0)
    const manager = managerOf(result.dirs.parent, managers, from) ?? (pnpm ? 'pnpm' : 'npm')
    return [{ kind: 'entry', ...found, reason, command: entries.command[row] ?? null, manager }]
  })
  // Stable: the analysis's order within each kind
  const declared = entryRows.filter((row) => MANIFEST.has(row.reason))
  const found = entryRows.filter((row) => !MANIFEST.has(row.reason))

  const conductorRows = conductors.count
    .flatMap((dependencies, row): ConductorRow[] => {
      const shown = at(conductors.file[row] ?? null, conductors.dir[row] ?? null)
      return shown ? [{ kind: 'conductor', ...shown, dependencies }] : []
    })
    .sort((a, b) => b.dependencies - a.dependencies)

  return { entries: [...declared, ...found], conductors: conductorRows }
}

/** Both lists as one, entry points first: the rows the keys go through. */
export function startRows(list: StartList): StartRow[] {
  return [...list.entries, ...list.conductors]
}

/** What a key does on the rows: a row made active, the active one opened, or nothing done. */
export type StartKey =
  | { kind: 'move'; to: number }
  | { kind: 'open'; row: number }
  | { kind: 'none' }

/**
 * The key pressed on `count` rows, `active` the active one if any; null for a key the rows leave
 * alone. Space, which would start the tour, is taken and does nothing.
 */
export function startKey(key: string, active: number | null, count: number): StartKey | null {
  const from = active ?? -1
  const to = (at: number): StartKey =>
    count === 0 ? { kind: 'none' } : { kind: 'move', to: Math.max(0, Math.min(count - 1, at)) }
  switch (key) {
    case 'ArrowDown':
      return to(from + 1)
    case 'ArrowUp':
      return to(from - 1)
    case 'Home':
      return to(0)
    case 'End':
      return to(count - 1)
    case 'Enter':
      return active === null || active >= count ? { kind: 'none' } : { kind: 'open', row: active }
    case ' ':
      return { kind: 'none' }
    default:
      return null
  }
}

/** What writes the lockfile of each folder that has one. */
function lockfileManagers(index: ResultIndex): Map<number, PackageManager> {
  const { files } = index.result
  const found = new Map<number, { manager: PackageManager; rank: number }>()
  files.name.forEach((name, file) => {
    const rank = LOCKFILES.findIndex(([lockfile]) => lockfile === name)
    const dir = files.dir[file]
    const lockfile = LOCKFILES[rank]
    if (lockfile === undefined || dir === undefined) {
      return
    }
    const known = found.get(dir)
    if (!known || rank < known.rank) {
      found.set(dir, { manager: lockfile[1], rank })
    }
  })
  return new Map([...found].map(([dir, { manager }]) => [dir, manager]))
}

/** The manager of the nearest folder with a lockfile, from this one up to the root. */
function managerOf(
  parents: readonly (number | null)[],
  managers: ReadonlyMap<number, PackageManager>,
  dir: number,
): PackageManager | null {
  let at: number | null = dir
  // A folder is never its own ancestor; the bound only guards a malformed result
  for (let steps = 0; at !== null && steps <= parents.length; steps++) {
    const manager = managers.get(at)
    if (manager) {
      return manager
    }
    at = parents[at] ?? null
  }
  return null
}
