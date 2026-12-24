import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import { type Ref, useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '../../ui/actions/Button'
import { SegmentedControl } from '../../ui/actions/SegmentedControl'
import { Icon } from '../../ui/brand/Icon'
import { EmptyState } from '../../ui/feedback/EmptyState'
import { InlineAlert } from '../../ui/feedback/InlineAlert'
import { LiveRegion } from '../../ui/feedback/LiveRegion'
import { GalleryCard, GalleryCardSkeleton } from './GalleryCard'
import styles from './GallerySection.module.css'
import { askedText, citiesOf, type GallerySort, galleryQuery, keepFirstPages } from './gallery-api'
import { buildHref, shownLine } from './gallery-text'
import { useGalleryView } from './gallery-view'

const TEXT = {
  title: 'Gallery',
  subtitle: 'Cities other people have built. Open any of them, no sign-in needed.',
  sort: 'Sort the gallery',
  filter: 'Filter by owner or repo',
  clear: 'Clear filter',
  loading: 'Loading the gallery',
  loadingMore: 'Loading more cities…',
  emptyTitle: 'No cities yet. Be the first to build one.',
  emptyBody:
    'Paste a public GitHub repository at the top of the page. A repository like expressjs/express takes about a minute.',
  build: 'Build a city',
  failedTitle: 'The gallery didn’t load.',
  failedBody:
    'Check your connection and try again. You can still paste a repository at the top of the page.',
  tryAgain: 'Try again',
  noCity: (text: string) => `No city for “${text}” yet.`,
  buildIt: 'Build it?',
  noCityBody: 'The filter looks at owner and repository names of cities already built.',
}

const SORTS: readonly { value: GallerySort; label: string }[] = [
  { value: 'popular', label: 'Popular' },
  { value: 'recent', label: 'Recent' },
]

const FIRST_SKELETONS = 8
const MORE_SKELETONS = 4
// A pause in the typing before the server is asked.
const TYPING_MS = 250
// The next page is asked for this far before its place comes into view.
const AHEAD = '600px'

interface GallerySectionProps {
  headingRef?: Ref<HTMLHeadingElement>
  // Back on the page, which shows as it was left; otherwise it starts anew.
  returning: boolean
  // Leads to the field that builds a city.
  onBuild: () => void
}

/** The cities already built, on the home page: a sort, a filter, and more as one scrolls. */
export function GallerySection({ headingRef, returning, onBuild }: GallerySectionProps) {
  const client = useQueryClient()
  const [view, setView] = useGalleryView(returning)
  // Before the first read of the cache.
  useState(() => {
    if (!returning) {
      keepFirstPages(client)
    }
  })
  const typed = useSettled(view.text, TYPING_MS)
  const text = askedText(typed)
  const gallery = useInfiniteQuery({
    ...galleryQuery({ sort: view.sort, text }),
    refetchOnMount: !returning,
  })
  const pages = gallery.data?.pages
  const cities = useMemo(() => pages && citiesOf(pages), [pages])
  const inputRef = useRef<HTMLInputElement>(null)
  const sectionRef = useRef<HTMLElement>(null)
  // The sort and filter being tried again.
  const asked = `${view.sort} ${text}`
  const [retried, setRetried] = useState<string | null>(null)
  const retrying = retried === asked
  // The card to give the focus to once it shows.
  const toFocus = useRef<number | null>(null)
  const { hasNextPage, isFetching, isPlaceholderData, fetchNextPage } = gallery
  // The alert stays while its Try again works, with the focus on it.
  const none = !pages || isPlaceholderData
  const failedMore = !none && (gallery.isFetchNextPageError || retrying)
  // Nothing read for this sort and filter: what is on screen, if anything, is of the one before.
  const failed = none && (gallery.isError || retrying)
  const loading = !failed && (!cities || (isPlaceholderData && cities.length === 0))
  // Never read as it first shows: there is nothing to sort, nor a sort to go back to.
  const untouched = view.sort === 'popular' && !view.text
  const empty = cities?.length === 0 && !failed && !isPlaceholderData
  const loadingMore = gallery.isFetchingNextPage && !none && !failedMore
  const now = new Date()

  const endRef = useNearView(
    hasNextPage && !isFetching && !isPlaceholderData && !failedMore,
    () => void fetchNextPage(),
  )

  const clear = () => {
    setView({ text: '' })
    inputRef.current?.focus()
  }
  // Try again goes with its alert: the focus goes to the first card it brought.
  const retry = async (read: () => Promise<{ isSuccess: boolean }>, card: number) => {
    setRetried(asked)
    if ((await read()).isSuccess) {
      toFocus.current = card
    }
    setRetried(null)
  }
  // After each render: the cards may come after the end of the retry.
  useEffect(() => {
    const at = toFocus.current
    const section = sectionRef.current
    if (at === null || !section) {
      return
    }
    const cards = section.querySelectorAll('a[data-city]')
    const target =
      cards[at] ?? (isFetching ? null : (cards[cards.length - 1] ?? section.querySelector('h2')))
    if (target instanceof HTMLElement) {
      toFocus.current = null
      target.focus()
    }
  })

  return (
    <section
      ref={sectionRef}
      id="gallery"
      aria-labelledby="gallery-title"
      className={styles.section}
    >
      <div className={styles.head}>
        <h2 id="gallery-title" ref={headingRef} tabIndex={-1} className={styles.title}>
          {TEXT.title}
        </h2>
        <p className={styles.subtitle}>{TEXT.subtitle}</p>
      </div>
      {!(failed && untouched) && !(empty && !text) && (
        <div className={styles.controls}>
          <SegmentedControl
            label={TEXT.sort}
            options={SORTS}
            value={view.sort}
            onChange={(sort) => setView({ sort })}
          />
          <FilterField
            value={view.text}
            inputRef={inputRef}
            onChange={(value) => setView({ text: value })}
            onClear={clear}
          />
        </div>
      )}
      <LiveRegion className={styles.contents}>
        {failed && (
          <FailedAlert retrying={retrying} onRetry={() => void retry(gallery.refetch, 0)} />
        )}
        {empty && text && <NoCity text={text} href={buildHref(typed)} onClear={clear} />}
      </LiveRegion>
      <LiveRegion className="visually-hidden">
        {loading
          ? TEXT.loading
          : cities && cities.length > 0 && !failed && !isPlaceholderData
            ? shownLine(view.sort, cities.length, hasNextPage)
            : null}
      </LiveRegion>
      {empty && !text && (
        <EmptyState
          title={TEXT.emptyTitle}
          action={
            <Button variant="primary" onClick={onBuild}>
              {TEXT.build}
            </Button>
          }
        >
          {TEXT.emptyBody}
        </EmptyState>
      )}
      {loading && (
        <div className={styles.grid} aria-busy="true">
          <Skeletons count={FIRST_SKELETONS} />
        </div>
      )}
      {cities && cities.length > 0 && !failed && (
        <ul
          className={styles.grid}
          aria-busy={loadingMore || isPlaceholderData}
          data-stale={isPlaceholderData || undefined}
        >
          {cities.map((city) => (
            <li key={city.repo} className={styles.item}>
              <GalleryCard city={city} now={now} />
            </li>
          ))}
          {loadingMore && <Skeletons as="li" count={MORE_SKELETONS} />}
        </ul>
      )}
      {loadingMore && <p className={styles.more}>{TEXT.loadingMore}</p>}
      <LiveRegion className={styles.contents}>
        {failedMore && (
          <FailedAlert
            retrying={retrying}
            onRetry={() => void retry(fetchNextPage, cities?.length ?? 0)}
          />
        )}
      </LiveRegion>
      <div ref={endRef} className={styles.end} aria-hidden="true" />
    </section>
  )
}

/** `value` once it has stopped changing for `ms`. */
function useSettled(value: string, ms: number): string {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms)
    return () => clearTimeout(timer)
  }, [value, ms])
  return settled
}

/**
 * Calls `onNear` when the end of the list comes near the window while `active`: again after each
 * page, as long as the end stays near.
 */
function useNearView(active: boolean, onNear: () => void) {
  const ref = useRef<HTMLDivElement>(null)
  const latest = useRef(onNear)
  latest.current = onNear
  useEffect(() => {
    const end = ref.current
    if (!active || !end) {
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          latest.current()
        }
      },
      { rootMargin: AHEAD },
    )
    observer.observe(end)
    return () => observer.disconnect()
  }, [active])
  return ref
}

interface FilterFieldProps {
  value: string
  inputRef: Ref<HTMLInputElement>
  onChange: (value: string) => void
  onClear: () => void
}

function FilterField({ value, inputRef, onChange, onClear }: FilterFieldProps) {
  return (
    <div className={styles.filter}>
      <Icon name="search" size={18} />
      <input
        ref={inputRef}
        className={styles.input}
        type="search"
        aria-label={TEXT.filter}
        placeholder={TEXT.filter}
        value={value}
        spellCheck={false}
        autoCapitalize="none"
        autoComplete="off"
        onChange={(event) => onChange(event.target.value)}
      />
      {value && (
        <button type="button" className={styles.clear} aria-label={TEXT.clear} onClick={onClear}>
          <Icon name="close" size={16} />
        </button>
      )}
    </div>
  )
}

interface NoCityProps {
  text: string
  // The page that builds it, when the text names a repository.
  href: string | null
  onClear: () => void
}

function NoCity({ text, href, onClear }: NoCityProps) {
  return (
    <div className={styles.noCity}>
      <p className={styles.noCityTitle}>
        {TEXT.noCity(text)}
        {href && (
          <>
            {' '}
            <a className={styles.link} href={href}>
              {TEXT.buildIt}
            </a>
          </>
        )}
      </p>
      <p className={styles.noCityBody}>{TEXT.noCityBody}</p>
      <Button onClick={onClear}>{TEXT.clear}</Button>
    </div>
  )
}

function FailedAlert({ retrying, onRetry }: { retrying: boolean; onRetry: () => void }) {
  return (
    <InlineAlert
      tone="error"
      title={TEXT.failedTitle}
      action={
        <Button variant="primary" loading={retrying} onClick={onRetry}>
          {TEXT.tryAgain}
        </Button>
      }
    >
      {TEXT.failedBody}
    </InlineAlert>
  )
}

function Skeletons({ count, as: Item = 'div' }: { count: number; as?: 'div' | 'li' }) {
  return Array.from({ length: count }, (_, index) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: the skeletons never move
    <Item key={index} className={styles.item} aria-hidden="true">
      <GalleryCardSkeleton />
    </Item>
  ))
}
