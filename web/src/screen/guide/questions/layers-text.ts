import { exactCount } from '../../../ui/display/count-format'
import { counted } from '../tour/tour-spans'

// What the answer to "What breaks the layers?" says: counts, never a judgement of the code.

export const LAYERS_QUESTION = {
  title: 'What breaks the layers?',
  subtitle: 'Imports from a lower island to a higher one',
}

export const PAIRS_HELP =
  '↑ ↓ to move · the city follows the selected pair · Enter lists its imports · Esc back'

export const IMPORTS_HELP = 'Enter selects the importing file · Esc back to the pairs'

/** When no import goes up: `imports` counts those between islands. */
export function noUpward(imports: number): { title: string; detail: string } {
  return {
    title: 'No import goes up a layer.',
    detail:
      imports === 1
        ? 'The 1 import between islands goes down a layer or stays on it.'
        : `All ${counted(imports, 'import')} between islands go down a layer or stay on it.`,
  }
}

/** "41 imports go up a layer", or "1 import goes up a layer". */
function goUp(imports: number): string {
  return `${counted(imports, 'import')} ${imports === 1 ? 'goes' : 'go'} up a layer`
}

/** The question's line in the guide's list. */
export function layersSubtitle(upward: number): string {
  return upward === 0 ? 'No import goes up a layer' : goUp(upward)
}

/** "**41 imports go up a layer** · 5 pairs of islands, most first"; the order is quieter. */
export function pairsSummary(upward: number, pairs: number): { count: string; rest: string } {
  return {
    count: goUp(upward),
    rest:
      pairs === 1 ? ' · 1 pair of islands' : ` · ${counted(pairs, 'pair')} of islands, most first`,
  }
}

/** Under a pair's islands: "9 in production code · from 3 files". */
export function pairDetail(production: number, files: number): string {
  return `${exactCount(production)} in production code · from ${counted(files, 'file')}`
}

/** What a pair's row says to a screen reader. */
export function pairLabel(pair: {
  fromName: string
  toName: string
  fromLayer: number
  toLayer: number
  upward: number
  production: number
  files: number
}): string {
  return `${pair.fromName}, layer ${pair.fromLayer}, to ${pair.toName}, layer ${pair.toLayer}: ${counted(pair.upward, 'import')}, ${pairDetail(pair.production, pair.files)}`
}

/** The button under the pairs: "Show the 12 imports". */
export function showImports(imports: number): string {
  return imports === 1 ? 'Show the import' : `Show the ${exactCount(imports)} imports`
}

/** The imports' subtitle: "12 imports going up · layer 1 to layer 3". */
export function importsSubtitle(imports: number, fromLayer: number, toLayer: number): string {
  return `${counted(imports, 'import')} going up · layer ${fromLayer} to layer ${toLayer}`
}

/** "**12 imports from 3 files** · 9 in production code, 3 in tests"; the split is quieter. */
export function importsSummary(
  imports: number,
  files: number,
  production: number,
  tests: number,
): { count: string; rest: string } {
  const split = tests > 0 ? `, ${exactCount(tests)} in tests` : ''
  return {
    count: `${counted(imports, 'import')} from ${counted(files, 'file')}`,
    rest: ` · ${exactCount(production)} in production code${split}`,
  }
}

/** Under the imports, when the city draws only some of them: "60 of 214 shown in the city". */
export function arcsShown(shown: number, imports: number): string | null {
  return shown < imports ? `${exactCount(shown)} of ${exactCount(imports)} shown in the city` : null
}

/** The link under the first imports. */
export function showAllImports(imports: number): string {
  return `Show all ${exactCount(imports)}`
}
