import type { ConfirmHelp } from '../../ui/actions/ConfirmField'
import type { SegmentedOption } from '../../ui/actions/SegmentedControl'
import { exactCount } from '../../ui/display/count-format'
import { byteSize } from './analysis-detail-text'
import {
  type AdminCity,
  type CitiesShown,
  CityGoneError,
  type CityPurged,
  type CityRebuilt,
  RepoUnavailableError,
} from './cities-api'
import { lastSeenLabel } from './users-text'

export const SHOWN_OPTIONS: readonly SegmentedOption<CitiesShown>[] = [
  { value: 'all', label: 'All' },
  { value: 'featured', label: 'Featured' },
  { value: 'hidden', label: 'Hidden' },
]

/** "2,410 cities · 1.8 GB": every stored city, whatever the filter. */
export function storedSummary(cities: number, bytes: number): string {
  return `${exactCount(cities)} ${cities === 1 ? 'city' : 'cities'} · ${byteSize(bytes)}`
}

/** "a1b2c3d": a commit as the table names it. */
export function shortSha(sha: string): string {
  return sha.slice(0, 7)
}

/** "+2 older", and what the button does: "Show the 3 stored commits". */
export function olderLabel(city: Pick<AdminCity, 'commits'>, open: boolean) {
  const older = city.commits.length - 1
  return {
    text: open ? 'Hide older' : `+${older} older`,
    name: open ? 'Hide the older commits' : `Show the ${city.commits.length} stored commits`,
  }
}

/** "2 min ago", or "Never" for a city nobody opened since views were counted. */
export function lastViewedLabel(city: Pick<AdminCity, 'lastViewedAt'>, now: Date): string {
  return city.lastViewedAt ? lastSeenLabel(city.lastViewedAt, now) : 'Never'
}

/** Why the table is empty: the filter, the search, or no city at all. */
export function citiesEmpty(shown: CitiesShown, search: string): { title: string; text: string } {
  if (search.trim() !== '') {
    return {
      title: `No city matches “${search.trim()}”.`,
      text: 'Check the spelling, or search a shorter part of the name.',
    }
  }
  if (shown === 'featured') {
    return {
      title: 'No featured city',
      text: 'Star a city to show it first in the gallery.',
    }
  }
  if (shown === 'hidden') {
    return { title: 'No hidden city', text: 'Every stored city shows in the gallery.' }
  }
  return { title: 'No cities stored yet', text: 'Cities show here once people build them.' }
}

/** The line of the featured card once an order is saved: "fastapi/fastapi moved to #2 · saved". */
export function movedStatus(repo: string, rank: number): string {
  return `${repo} moved to #${rank} · saved`
}

export const ORDER_FAILED = 'The order couldn’t be saved. Nothing was changed.'

const LOGGED = 'Logged in the audit log.'

export interface CityToast {
  tone: 'success' | 'info' | 'error'
  title: string
  body: string
}

/** The toast once a star is pressed. */
export function featuredToast(repo: string, featured: boolean, rank: number): CityToast {
  return featured
    ? { tone: 'success', title: `${repo} featured as #${rank}`, body: LOGGED }
    : { tone: 'success', title: `${repo} no longer featured`, body: LOGGED }
}

/** The toast once a city is hidden or shown again. */
export function hiddenToast(repo: string, hidden: boolean): CityToast {
  return hidden
    ? {
        tone: 'success',
        title: `${repo} hidden from the gallery`,
        body: `Its link still opens it. ${LOGGED}`,
      }
    : { tone: 'success', title: `${repo} shown in the gallery again`, body: LOGGED }
}

/** The toast once purged: what went, and what it freed. */
export function purgedToast(repo: string, commit: string | null, purged: CityPurged): CityToast {
  const what = purged.whole || commit === null ? repo : `${repo} · ${shortSha(commit)}`
  return {
    tone: 'success',
    title: `${what} purged`,
    body: `${byteSize(purged.bytes)} freed. ${LOGGED}`,
  }
}

/** The toast once a rebuild is asked: queued, joined, or nothing to do. */
export function rebuiltToast(repo: string, rebuilt: CityRebuilt): CityToast {
  switch (rebuilt.outcome) {
    case 'queued':
      return {
        tone: 'success',
        title: `Rebuild queued for ${repo}`,
        body: `At no cost to anyone. ${LOGGED}`,
      }
    case 'joined':
      return {
        tone: 'info',
        title: `${repo} is already building`,
        body: 'The rebuild follows the analysis under way.',
      }
    case 'stored':
      return {
        tone: 'info',
        title: `${repo} is up to date`,
        body: 'Its city is built at the last commit already. Nothing was run.',
      }
  }
}

/** The toast of a failure, and whether the city may have changed meanwhile. */
export function failedToast(error: unknown, repo: string): { toast: CityToast; ends: boolean } {
  if (error instanceof CityGoneError) {
    return {
      toast: {
        tone: 'info',
        title: `${repo} is no longer stored`,
        body: 'It was purged meanwhile. The list shows what is stored now.',
      },
      ends: true,
    }
  }
  if (error instanceof RepoUnavailableError) {
    return {
      toast: {
        tone: 'error',
        title: `${repo} can’t be rebuilt`,
        body: 'GitHub no longer has it as a public repository, or it is empty. Nothing was run.',
      },
      ends: false,
    }
  }
  return {
    toast: {
      tone: 'error',
      title: 'The change couldn’t be saved.',
      body: 'Nothing was changed. Try again in a moment.',
    },
    ends: false,
  }
}

/** What the purge dialog says it deletes, by what is chosen. */
export function purgeText(
  city: Pick<AdminCity, 'commits' | 'bytes'>,
  commit: string | null,
): string {
  if (commit === null) {
    const commits = city.commits.length === 1 ? 'its stored commit' : 'its stored commits'
    return `This deletes the city and ${commits} (${byteSize(city.bytes)}). Links to it will show “Build this city” again; the analysis history stays.`
  }
  const bytes = city.commits.find((stored) => stored.sha === commit)?.bytes ?? 0
  return `This deletes commit ${shortSha(commit)} (${byteSize(bytes)}). Links to this version stop opening; the city keeps its other commits and the analysis history stays.`
}

/** "The whole repository (3 commits)". */
export function wholeLabel(city: Pick<AdminCity, 'commits'>): string {
  const count = city.commits.length
  return `The whole repository (${count} ${count === 1 ? 'commit' : 'commits'})`
}

export const PURGE_HELP: ConfirmHelp = {
  empty: 'The purge button unlocks when the name matches.',
  mismatch: 'Keep typing: it must match the repository’s name exactly.',
  match: 'Name matches.',
}
