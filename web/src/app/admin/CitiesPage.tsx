import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { Button } from '../../ui/actions/Button'
import { SegmentedControl } from '../../ui/actions/SegmentedControl'
import { Switch } from '../../ui/actions/Switch'
import { type DenseColumn, DenseTable } from '../../ui/admin/DenseTable'
import { ReorderList } from '../../ui/admin/ReorderList'
import { TableSearch } from '../../ui/admin/TableSearch'
import { pageOf, rangeLabel } from '../../ui/admin/table-sort'
import { Icon } from '../../ui/brand/Icon'
import { exactCount } from '../../ui/display/count-format'
import { pageTitle, usePageFocus, usePageTitle } from '../routes/use-page'
import styles from './AdminPage.module.css'
import { byteSize } from './analysis-detail-text'
import citiesStyles from './CitiesPage.module.css'
import { type AdminCity, type CitiesShown, citiesQuery, featuredQuery } from './cities-api'
import {
  citiesEmpty,
  lastViewedLabel,
  olderLabel,
  SHOWN_OPTIONS,
  shortSha,
  storedSummary,
} from './cities-text'
import { useSearchPage } from './search-page'
import { useFeaturedOrder, useHiddenToggle, usePurgeDialog, useRebuild } from './use-city-action'
import { useDebounced } from './use-debounced'

const TEXT = {
  tab: 'Cities · Admin',
  title: 'Cities',
  subtitle: 'Every stored city',
  featuredTitle: 'Featured order',
  featuredHint:
    'Shown first in the gallery, in this order. Drag, or use the arrows. Star a city below to add it.',
  search: 'Search a repository',
  shown: 'Show',
  table: 'Cities',
  latest: 'latest',
  never: 'Never',
  featured: (repo: string) => `Featured: ${repo}`,
  hidden: (repo: string) => `Hidden from the gallery: ${repo}`,
  rebuild: 'Rebuild',
  rebuildName: (repo: string) => `Rebuild ${repo}`,
  purge: 'Purge…',
  purgeName: (repo: string) => `Purge ${repo}…`,
  purgeCommit: (sha: string) => `Purge commit ${sha}…`,
  showAll: 'Show all cities',
  failedTitle: 'Cities couldn’t be loaded.',
  failedBody: 'Nothing was changed. Check the connection, then try again.',
}

// Typing pauses this long before the list is asked again.
const SEARCH_DELAY = 250

interface RowActions {
  star: (city: AdminCity) => void
  starring: string | null
  hide: (city: AdminCity, hidden: boolean) => void
  // The switch being saved, shown as asked until the answer.
  hiding: { repo: string; hidden: boolean } | null
  rebuild: (city: AdminCity) => void
  rebuilding: string | null
  purge: (city: AdminCity, commit: string) => void
  // Whose older commits are shown.
  opened: ReadonlySet<string>
  toggle: (city: AdminCity) => void
}

function CommitsCell({ city, act }: { city: AdminCity; act: RowActions }) {
  const [latest, ...older] = city.commits
  const open = act.opened.has(city.repo)
  const more = olderLabel(city, open)
  return (
    <div className={citiesStyles.commits}>
      <span className={citiesStyles.commitLine}>
        <span className={styles.mono} title={latest?.sha}>
          {latest && shortSha(latest.sha)} · {TEXT.latest}
        </span>
        {older.length > 0 && (
          <button
            type="button"
            className={citiesStyles.older}
            aria-expanded={open}
            aria-label={more.name}
            onClick={() => act.toggle(city)}
          >
            {more.text}
          </button>
        )}
      </span>
      {open &&
        older.map((commit) => (
          <span key={commit.sha} className={citiesStyles.commitLine}>
            <span className={styles.mono} title={commit.sha}>
              {shortSha(commit.sha)}
            </span>
            <button
              type="button"
              className={citiesStyles.older}
              aria-label={TEXT.purgeCommit(shortSha(commit.sha))}
              onClick={() => act.purge(city, commit.sha)}
            >
              {TEXT.purge}
            </button>
          </span>
        ))}
    </div>
  )
}

function columns(now: Date, act: RowActions): DenseColumn<AdminCity>[] {
  return [
    {
      key: 'repo',
      header: 'Repository',
      width: 'minmax(0, 1fr)',
      title: (city) => city.repo,
      cell: (city) => (
        <Link
          to={`/${city.repo}`}
          className={`${styles.mono} ${styles.link} ${city.hidden ? citiesStyles.hiddenRepo : ''}`}
        >
          {city.repo}
        </Link>
      ),
    },
    {
      key: 'commits',
      header: 'Commits stored',
      width: '190px',
      cell: (city) => <CommitsCell city={city} act={act} />,
    },
    {
      key: 'size',
      header: 'Size',
      width: '70px',
      align: 'end',
      cell: (city) => byteSize(city.bytes),
    },
    {
      key: 'views',
      header: 'Views 30 d',
      width: '84px',
      align: 'end',
      cell: (city) => exactCount(city.views),
    },
    {
      key: 'viewed',
      header: 'Last viewed',
      width: '100px',
      cell: (city) =>
        city.lastViewedAt ? (
          <time dateTime={city.lastViewedAt.toISOString()}>{lastViewedLabel(city, now)}</time>
        ) : (
          TEXT.never
        ),
    },
    {
      key: 'featured',
      header: 'Featured',
      width: '82px',
      cell: (city) => (
        <button
          type="button"
          className={citiesStyles.star}
          aria-pressed={city.featuredRank !== null}
          aria-label={TEXT.featured(city.repo)}
          aria-busy={act.starring === city.repo || undefined}
          onClick={() => act.star(city)}
        >
          <Icon name="star" size={16} />
          {city.featuredRank !== null && (
            <span className={citiesStyles.rank}>#{city.featuredRank}</span>
          )}
        </button>
      ),
    },
    {
      key: 'hidden',
      header: 'Hidden',
      width: '70px',
      cell: (city) => (
        <Switch
          size="sm"
          label={TEXT.hidden(city.repo)}
          checked={act.hiding?.repo === city.repo ? act.hiding.hidden : city.hidden}
          onChange={(hidden) => act.hide(city, hidden)}
        />
      ),
    },
    {
      key: 'actions',
      header: '',
      width: '180px',
      align: 'end',
      cell: (city) => (
        <span className={citiesStyles.actions}>
          <Button
            size="sm"
            aria-label={TEXT.rebuildName(city.repo)}
            loading={act.rebuilding === city.repo}
            onClick={() => act.rebuild(city)}
          >
            {TEXT.rebuild}
          </Button>
          <Button
            size="sm"
            aria-label={TEXT.purgeName(city.repo)}
            onClick={() => act.purge(city, city.commits[0]?.sha ?? '')}
          >
            {TEXT.purge}
          </Button>
        </span>
      ),
    },
  ]
}

interface CitiesPageProps {
  // Fixed by tests.
  now?: Date
}

/** Every stored city, the most viewed first: featured, hidden, purged, rebuilt. */
export function CitiesPage({ now = new Date() }: CitiesPageProps) {
  usePageTitle(pageTitle(TEXT.tab))
  const heading = usePageFocus<HTMLHeadingElement>()
  const [shown, setShown] = useState<CitiesShown>('all')
  const [search, setSearch] = useState('')
  const settled = useDebounced(search, SEARCH_DELAY)
  const [page, setPage] = useSearchPage(settled)
  const list = useQuery(citiesQuery({ shown, search: settled, page }))
  const featured = useQuery(featuredQuery())
  const data = list.data
  const order = useFeaturedOrder(featured.data)
  const hide = useHiddenToggle()
  const rebuild = useRebuild()
  const purging = usePurgeDialog()
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set())
  // The last element of the table to have the focus: a purge or a filter may take it away, and the
  // heading then takes it back rather than leaving it on nothing.
  const lastFocused = useRef<Element | null>(null)
  const remember = () => {
    lastFocused.current = document.activeElement
  }
  const act: RowActions = {
    star: order.star,
    starring: order.starring,
    hide: (city, hidden) => {
      if (!hide.isPending) {
        hide.mutate({ city, hidden })
      }
    },
    hiding:
      hide.isPending && hide.variables
        ? { repo: hide.variables.city.repo, hidden: hide.variables.hidden }
        : null,
    rebuild: (city) => {
      if (!rebuild.isPending) {
        rebuild.mutate(city)
      }
    },
    rebuilding: rebuild.isPending ? (rebuild.variables?.repo ?? null) : null,
    purge: (city, commit) => {
      remember()
      purging.ask(city, commit)
    },
    opened,
    toggle: (city) => {
      const next = new Set(opened)
      if (!next.delete(city.repo)) {
        next.add(city.repo)
      }
      setOpened(next)
    },
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new reading of the list may take the focused button away
  useEffect(() => {
    const gone = lastFocused.current && !lastFocused.current.isConnected
    const lost = document.activeElement === document.body || document.activeElement === null
    if (!purging.open && gone && lost) {
      lastFocused.current = null
      heading.current?.focus()
    }
  }, [data, purging.open, heading])
  const shownPage = pageOf(data?.total ?? 0, (data?.page ?? 1) - 1, data?.pageSize ?? 1)
  const tableStatus = list.isError ? 'error' : data ? 'ready' : 'loading'
  const featuredItems = (featured.data ?? []).map((repo) => ({ key: repo, name: repo }))
  const narrowed = shown !== 'all' || settled.trim() !== ''
  return (
    <>
      <header className={styles.header}>
        <h1 ref={heading} tabIndex={-1} className={styles.title}>
          {TEXT.title}
        </h1>
        <p className={styles.subtitle}>{TEXT.subtitle}</p>
      </header>
      {featuredItems.length > 0 && (
        <section className={citiesStyles.card} aria-labelledby="featured-order">
          <h2 id="featured-order" className={citiesStyles.cardTitle}>
            {TEXT.featuredTitle}
          </h2>
          <p className={citiesStyles.hint}>{TEXT.featuredHint}</p>
          <ReorderList
            label={TEXT.featuredTitle}
            items={featuredItems}
            onMove={order.move}
            status={order.status}
          />
        </section>
      )}
      <div className={styles.toolbar}>
        <TableSearch placeholder={TEXT.search} value={search} onChange={setSearch} />
        <SegmentedControl
          size="sm"
          label={TEXT.shown}
          options={SHOWN_OPTIONS}
          value={shown}
          onChange={(value) => {
            setShown(value)
            setPage(1)
          }}
        />
        {data && (
          <p className={citiesStyles.summary}>{storedSummary(data.stored, data.storedBytes)}</p>
        )}
      </div>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: only notes where the focus was */}
      <div
        onFocus={(event) => {
          lastFocused.current = event.target
        }}
      >
        <DenseTable
          label={TEXT.table}
          columns={columns(now, act)}
          rows={data?.cities ?? []}
          rowKey={(city) => city.repo}
          sort={{ column: 'views', direction: 'descending' }}
          status={tableStatus}
          skeletonRows={8}
          empty={{
            ...citiesEmpty(shown, settled),
            action: narrowed ? (
              <Button
                size="sm"
                onClick={() => {
                  setShown('all')
                  setSearch('')
                  setPage(1)
                }}
              >
                {TEXT.showAll}
              </Button>
            ) : undefined,
          }}
          error={{
            title: TEXT.failedTitle,
            text: TEXT.failedBody,
            onRetry: () => void list.refetch(),
            retrying: list.isFetching,
          }}
          footer={{
            range: rangeLabel(shownPage, data?.total ?? 0),
            hasPrevious: shownPage.hasPrevious,
            hasNext: shownPage.hasNext,
            onPrevious: () => setPage(shownPage.index),
            onNext: () => setPage(shownPage.index + 2),
          }}
        />
      </div>
      {purging.dialog}
    </>
  )
}
