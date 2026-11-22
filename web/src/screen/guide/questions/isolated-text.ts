import { exactCount } from '../../../ui/display/count-format'
import { counted } from '../tour/tour-spans'

// What the answer to "Which files are isolated?" says: facts, never a judgement of the files.

export const ISOLATED_QUESTION = {
  title: 'Which files are isolated?',
  subtitle: 'Files nothing imports and that import nothing',
}

export const NO_ISOLATED = {
  title: 'No isolated files.',
  detail:
    'Every code file imports another one or is imported. Tests, configuration, type declarations and generated code are not counted.',
}

export const ISOLATED_NOTE =
  'Tests, configuration, type declarations and generated code are not counted. Within an island, longest files first.'

export const ISOLATED_HELP = '↑ ↓ to move · → opens an island · Enter selects the file · Esc back'

/** The question's line in the guide's list: "61 files nothing imports and that import nothing". */
export function isolatedSubtitle(files: number): string {
  if (files === 0) {
    return 'No isolated files'
  }
  return files === 1
    ? '1 file nothing imports and that imports nothing'
    : `${exactCount(files)} files nothing imports and that import nothing`
}

/** "**61 isolated files** · 5,412 lines · by island, most first"; the order is quieter. */
export function isolatedSummary(
  files: number,
  lines: number,
): { files: string; lines: string; rest: string } {
  return {
    files: counted(files, 'isolated file'),
    lines: ` · ${counted(lines, 'line')}`,
    rest: ' · by island, most first',
  }
}

/** A file's reason: "212 lines". */
export function fileLines(lines: number): string {
  return counted(lines, 'line')
}

/** The link under the first files of an island: "Show 18 more in build". */
export function showMore(more: number, island: string): string {
  return `Show ${exactCount(more)} more in ${island}`
}

/** What an island's row says to a screen reader: "build, 23 isolated files". */
export function islandLabel(island: string, files: number): string {
  return `${island}, ${counted(files, 'isolated file')}`
}
