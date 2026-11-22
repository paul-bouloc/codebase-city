import type { EntryReason } from '../../../data/generated/EntryReason'
import { counted } from '../tour/tour-spans'
import type { EntryRow, PackageManager, StartList } from './start'

// What the answer to "Where do I start?" says.

export const START_QUESTION = {
  title: 'Where do I start?',
  subtitle: 'Entry points and the files everything goes through',
}

/** The question's line in the guide's list when the analysis found neither. */
export const NOTHING_MEASURED = 'Nothing measured'

export const CONDUCTORS_NOTE = 'Files that depend, directly or not, on a large part of the code.'

export const NO_ENTRY = {
  title: 'No entry point found.',
  detail:
    'No main, bin or script in the manifests, and every code file is imported by another one.',
}

export const NO_CONDUCTOR = {
  title: 'No conductor found.',
  detail: 'No file depends on a large part of the code.',
}

export const START_HELP =
  '↑ ↓ to move · Enter flies to the file and selects it · Esc back to questions'

const REASONS: Record<EntryReason, string> = {
  packageMain: 'main in package.json',
  packageBin: 'bin in package.json',
  packageScript: 'script in package.json',
  pyprojectScript: 'script in pyproject.toml',
  setupCfgScript: 'console script in setup.cfg',
  goMain: 'Go main',
  mainModule: '__main__.py of its package',
  mainBlock: 'if __name__ == "__main__"',
  framework: 'Django or ASGI/WSGI file',
  conventionalName: 'named like an entry point',
  noImporter: 'no file imports it',
}

/** How each tool runs a script of package.json. */
const RUN: Record<PackageManager, (script: string) => string> = {
  npm: (script) => `npm run ${script}`,
  pnpm: (script) => `pnpm ${script}`,
  yarn: (script) => `yarn ${script}`,
  bun: (script) => `bun run ${script}`,
}

/**
 * Why a file is an entry point, and the command in its chip: `script “dev”` and `npm run dev`,
 * `bin in package.json` and `code`.
 */
export function entryReason(row: EntryRow): { reason: string; command: string | null } {
  const { reason, command, manager } = row
  if (reason === 'packageScript' && command !== null) {
    return { reason: `script “${command}”`, command: RUN[manager](command) }
  }
  return { reason: REASONS[reason], command }
}

/** "depends on 4,812 files". */
export function conductorReason(dependencies: number): string {
  return `depends on ${counted(dependencies, 'file')}`
}

/** "5 entry points and 3 conductors · all shown in the city"; the counts stand out. */
export function startSummary(list: StartList): {
  entries: string
  conductors: string
  rest: string | null
} {
  const entries = list.entries.length
  const conductors = list.conductors.length
  return {
    entries: entries === 0 ? 'No entry point' : counted(entries, 'entry point'),
    conductors: conductors === 0 ? 'no conductor' : counted(conductors, 'conductor'),
    rest: entries > 0 && conductors > 0 ? '· all shown in the city' : null,
  }
}

/** A group's heading: "ENTRY POINTS · 5". */
export function groupHeading(name: string, count: number): string {
  return `${name} · ${count}`
}

/** The question's line in the guide's list. */
export function startSubtitle(list: StartList): string {
  return list.entries.length === 0 && list.conductors.length === 0
    ? NOTHING_MEASURED
    : START_QUESTION.subtitle
}
