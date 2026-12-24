import type { Language } from '../../data/file-kinds'
import { exactCount } from '../../ui/display/count-format'
import { lastSeenLabel } from '../admin/users-text'
import { languageColour } from '../build/build-text'
import { readRepoInput } from '../home/repo-input'
import { fullName } from '../routes/repo-name'
import type { GalleryCity, GallerySort } from './gallery-api'

/** "15,212 files · analyzed 2 days ago", or the date alone when the count is unknown. */
export function cardMeta({ files, builtAt }: Pick<GalleryCity, 'files' | 'builtAt'>, now: Date) {
  const ago = lastSeenLabel(builtAt, now)
  const analyzed = `analyzed ${ago === 'now' ? 'just now' : ago}`
  return files === null
    ? analyzed
    : `${exactCount(files)} ${files === 1 ? 'file' : 'files'} · ${analyzed}`
}

/** "Top view of the express city: 5 islands". */
export function mapLabel(repo: string, islands: number): string {
  const name = repo.slice(repo.indexOf('/') + 1)
  return `Top view of the ${name} city: ${exactCount(islands)} ${islands === 1 ? 'island' : 'islands'}`
}

/** The languages of a card, as the badges colour them. */
export function cardLanguages(names: readonly string[]): Language[] {
  return names.map(languageColour)
}

/** The page that builds what was typed in the filter, when it names a repository. */
export function buildHref(typed: string): string | null {
  const input = readRepoInput(typed)
  return input ? `/${fullName(input.name)}` : null
}

/** What a screen reader hears once the cards have changed, wherever it is on the page. */
export function shownLine(sort: GallerySort, shown: number, more: boolean): string {
  return `Gallery, ${sort}: ${exactCount(shown)} ${shown === 1 ? 'city' : 'cities'} shown${more ? ', more below' : ''}`
}
