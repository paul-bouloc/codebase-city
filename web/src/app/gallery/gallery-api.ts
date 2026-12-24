import {
  type InfiniteData,
  infiniteQueryOptions,
  keepPreviousData,
  type QueryClient,
} from '@tanstack/react-query'
import type { CityMap } from '../../data/generated/CityMap'
import type { Paint } from '../../data/generated/Paint'
import type { ParcelNature } from '../../data/generated/ParcelNature'
import type { Rects } from '../../data/generated/Rects'
import type { Thumbnail } from '../../data/generated/Thumbnail'
import { readRepoInput } from '../home/repo-input'
import { fullName } from '../routes/repo-name'

export type GallerySort = 'popular' | 'recent'

/** A city as a card shows it. */
export interface GalleryCity {
  // "owner/name", as GitHub spells it.
  repo: string
  featured: boolean
  builtAt: Date
  // Null when the server does not know.
  files: number | null
  // Null when the server could not work it out, or sends one this page cannot read: the card shows the sea alone.
  thumbnail: Thumbnail | null
}

export interface GalleryPage {
  cities: GalleryCity[]
  // The offset of the next page; null after the last.
  next: number | null
}

export interface GalleryFilter {
  sort: GallerySort
  // Part of "owner/name".
  text: string
}

export class GalleryResponseError extends Error {}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>

const ROUTE = '/api/gallery'
// The longest text the server takes.
const MAX_TEXT = 100

const PAINTS: readonly Paint[] = ['t', 'j', 'p', 'g', 's', 'c']
const NATURES: readonly ParcelNature[] = ['normal', 'tests', 'unanalyzed']

function fail(what: string): never {
  throw new GalleryResponseError(`Unexpected ${what} from ${ROUTE}`)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function counts(value: unknown): value is number[] {
  return Array.isArray(value) && value.every(count)
}

function oneOf<T extends string>(value: unknown, known: readonly T[]): value is T[] {
  return Array.isArray(value) && value.every((item) => known.includes(item as T))
}

function readRects(value: unknown): Rects {
  if (!isRecord(value)) {
    fail('map')
  }
  const { x, y, width, height } = value
  if (
    !counts(x) ||
    !counts(y) ||
    !counts(width) ||
    !counts(height) ||
    y.length !== x.length ||
    width.length !== x.length ||
    height.length !== x.length
  ) {
    fail('map')
  }
  return { x, y, width, height }
}

function readMap(value: unknown): CityMap {
  if (!isRecord(value)) {
    fail('map')
  }
  const grounds = readRects(value.grounds)
  const { natures, side, buildings, paints } = value
  if (
    !oneOf(natures, NATURES) ||
    natures.length !== grounds.x.length ||
    !count(side) ||
    !counts(buildings) ||
    !oneOf(paints, PAINTS) ||
    paints.length !== buildings.length
  ) {
    fail('map')
  }
  return {
    islands: readRects(value.islands),
    bridges: readRects(value.bridges),
    grounds,
    natures,
    side,
    buildings,
    paints,
  }
}

function readThumbnail(value: unknown): Thumbnail {
  if (
    !isRecord(value) ||
    !Array.isArray(value.languages) ||
    !value.languages.every((language) => typeof language === 'string') ||
    !count(value.islandCount)
  ) {
    fail('thumbnail')
  }
  return {
    languages: value.languages,
    islandCount: value.islandCount,
    map: readMap(value.map),
  }
}

/** What `read` makes of `value`, or null when it cannot. */
function readable<T>(read: (value: unknown) => T, value: unknown): T | null {
  try {
    return read(value)
  } catch {
    return null
  }
}

function readCity(value: unknown): GalleryCity {
  if (
    !isRecord(value) ||
    typeof value.repo !== 'string' ||
    !value.repo.includes('/') ||
    typeof value.featured !== 'boolean' ||
    !(value.files === null || count(value.files))
  ) {
    fail('city')
  }
  const builtAt = typeof value.builtAt === 'string' ? new Date(value.builtAt) : null
  if (!builtAt || Number.isNaN(builtAt.getTime())) {
    fail('date')
  }
  return {
    repo: value.repo,
    featured: value.featured,
    builtAt,
    files: value.files,
    thumbnail: value.thumbnail === null ? null : readable(readThumbnail, value.thumbnail),
  }
}

/**
 * Checks the body of a 200 from `GET /api/gallery`. A city or a thumbnail that makes no sense is
 * left out, not the page: a tab may be older than the server.
 */
export function readGalleryPage(body: unknown): GalleryPage {
  if (!isRecord(body) || !Array.isArray(body.cities)) {
    fail('answer')
  }
  const { next } = body
  if (!(next === null || (count(next) && next > 0))) {
    fail('next page')
  }
  const cities = body.cities.map((city) => readable(readCity, city))
  return { cities: cities.filter((city) => city !== null), next }
}

/** The address of a page: only what differs from the defaults. */
export function galleryUrl({ sort, text }: GalleryFilter, offset: number): string {
  const params = new URLSearchParams()
  if (sort !== 'popular') {
    params.set('sort', sort)
  }
  if (text) {
    params.set('q', text)
  }
  if (offset > 0) {
    params.set('offset', String(offset))
  }
  const query = params.toString()
  return query ? `${ROUTE}?${query}` : ROUTE
}

/** The filter's text as the server is asked for it: a pasted address asks for its repository. */
export function askedText(typed: string): string {
  const input = readRepoInput(typed)
  return (input ? fullName(input.name) : typed.trim()).slice(0, MAX_TEXT)
}

export async function fetchGalleryPage(
  filter: GalleryFilter,
  offset: number,
  signal?: AbortSignal,
  fetchFn: Fetch = fetch,
): Promise<GalleryPage> {
  const url = galleryUrl(filter, offset)
  const response = await fetchFn(url, { signal, headers: { Accept: 'application/json' } })
  if (!response.ok) {
    throw new GalleryResponseError(`${ROUTE} answered ${response.status}`)
  }
  return readGalleryPage(await response.json())
}

/**
 * The gallery, a page at a time. Kept while the tab lives, so that coming back from a city finds
 * the same cards at the same place; the cards shown stay while another sort or filter is read, not
 * if it fails.
 */
export function galleryQuery(filter: GalleryFilter) {
  return infiniteQueryOptions({
    queryKey: ['gallery', filter.sort, filter.text],
    queryFn: ({ pageParam, signal }) => fetchGalleryPage(filter, pageParam, signal),
    initialPageParam: 0,
    getNextPageParam: (last: GalleryPage) => last.next,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    gcTime: 30 * 60_000,
    refetchOnWindowFocus: false,
    retry: false,
    // Offline, fail at once (the alert and Try again) rather than wait for the network.
    networkMode: 'always',
  })
}

/**
 * Forgets the pages past the first ones: who comes back by a link starts again at the top, and
 * only that page is worth reading again.
 */
export function keepFirstPages(client: QueryClient) {
  client.setQueriesData<InfiniteData<GalleryPage, number>>(
    { queryKey: ['gallery'] },
    (data) => data && { pages: data.pages.slice(0, 1), pageParams: data.pageParams.slice(0, 1) },
    // Out of date at once.
    { updatedAt: 0 },
  )
}

/**
 * The cities of the pages read, each once: the order may change between two pages, and bring one
 * back.
 */
export function citiesOf(pages: readonly GalleryPage[]): GalleryCity[] {
  const seen = new Set<string>()
  return pages
    .flatMap((page) => page.cities)
    .filter(({ repo }) => {
      const known = seen.has(repo)
      seen.add(repo)
      return !known
    })
}
