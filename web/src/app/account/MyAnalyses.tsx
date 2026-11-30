// biome-ignore-all lint/a11y/useSemanticElements: a grid with table roles, so each row stays a link
// biome-ignore-all lint/a11y/useFocusableInteractive: a static table: its links take the focus
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import { type MouseEvent, useEffect, useRef } from 'react'
import { Button } from '../../ui/actions/Button'
import { LinkButton } from '../../ui/actions/LinkButton'
import { Badge } from '../../ui/display/Badge'
import { EmptyState } from '../../ui/feedback/EmptyState'
import { InlineAlert } from '../../ui/feedback/InlineAlert'
import { LiveRegion } from '../../ui/feedback/LiveRegion'
import { Skeleton } from '../../ui/feedback/Skeleton'
import type { FailedAnalysisState } from '../repo/failed-analysis'
import { SESSION_KEY } from '../session/use-session'
import styles from './MyAnalyses.module.css'
import {
  costLabel,
  entryDate,
  entryLink,
  type HistoryEntry,
  HistorySignedOutError,
  historyCount,
  historyQuery,
  opensFailedHere,
  showingLine,
} from './my-analyses'

const TEXT = {
  title: 'My analyses',
  repository: 'Repository',
  date: 'Date',
  status: 'Status',
  cost: 'Cost',
  loading: 'Loading your analyses',
  emptyTitle: 'No analyses yet',
  emptyBody:
    'Cities you build will be listed here, with their status and what they cost. Opening cities others built is free and isn’t listed.',
  build: 'Build a city',
  failedTitle: 'We couldn’t load your analyses.',
  failedBody: 'Try again in a moment.',
  tryAgain: 'Try again',
  more: 'Show 10 more',
}

interface MyAnalysesProps {
  // Whose history: another account is another cache.
  login: string
  // Opens a failed build's page with the build in the navigation's state.
  onOpenFailed: (href: string, state: FailedAnalysisState) => void
  // The browser's own by default; fixed by tests.
  timeZone?: string
}

/** The analyses the signed-in user launched, ten at a time, newest first. */
export function MyAnalyses({ login, onOpenFailed, timeZone }: MyAnalysesProps) {
  const history = useInfiniteQuery(historyQuery(login))
  const client = useQueryClient()
  // Signed out meanwhile: the session, read again, takes the page home.
  const signedOut = history.error instanceof HistorySignedOutError
  useEffect(() => {
    if (signedOut) {
      void client.invalidateQueries({ queryKey: SESSION_KEY })
    }
  }, [signedOut, client])
  const titleRef = useRef<HTMLHeadingElement>(null)
  const tableRef = useRef<HTMLDivElement>(null)
  const moreAlertRef = useRef<HTMLDivElement>(null)
  const pages = history.data?.pages
  const first = pages?.[0]
  const entries = pages?.flatMap((page) => page.entries) ?? []
  // Show 10 more gives the focus to the first new row once it is there.
  const links = useRef(new Map<number, HTMLAnchorElement>())
  const focusAt = useRef<number | null>(null)
  const firstNew = focusAt.current !== null ? entries[focusAt.current] : undefined
  useEffect(() => {
    if (firstNew) {
      focusAt.current = null
      links.current.get(firstNew.id)?.focus()
    }
  }, [firstNew])

  const failedFirst = history.isError && !first
  const failedMore = history.isFetchNextPageError

  // Asks for the next page and gives the focus to its first row. When none came, the request is
  // dropped, so that no later read steals the focus: after an error the focus goes to Try again
  // (once the alert is there), after an empty page (rows forgotten meanwhile) to the table.
  const focusRetry = useRef(false)
  useEffect(() => {
    if (failedMore && focusRetry.current) {
      focusRetry.current = false
      moreAlertRef.current?.querySelector('button')?.focus({ preventScroll: true })
    }
  }, [failedMore])
  const showMore = async () => {
    const index = entries.length
    focusAt.current = index
    const read = await history.fetchNextPage()
    const shown = read.data?.pages.reduce((sum, page) => sum + page.entries.length, 0) ?? 0
    if (focusAt.current !== index || shown > index) {
      return
    }
    focusAt.current = null
    if (read.isError) {
      // Already shown, or about to be: the effect above takes over.
      const retry = moreAlertRef.current?.querySelector('button')
      if (retry) {
        retry.focus({ preventScroll: true })
      } else {
        focusRetry.current = true
      }
    } else {
      tableRef.current?.focus({ preventScroll: true })
    }
  }
  // Try again on the first page: its button goes with the alert, the focus to the section's title.
  const retryFirst = async () => {
    if ((await history.refetch()).isSuccess) {
      titleRef.current?.focus({ preventScroll: true })
    }
  }
  const loading = !first && !failedFirst

  return (
    <section aria-labelledby="my-analyses" className={styles.section}>
      <div className={styles.head}>
        <h2 id="my-analyses" ref={titleRef} tabIndex={-1} className={styles.title}>
          {TEXT.title}
        </h2>
        {first && <p className={styles.count}>{historyCount(first.total, first.usedThisMonth)}</p>}
      </div>
      <LiveRegion className={styles.alert}>
        {failedFirst && (
          <FailedAlert retrying={history.isFetching} onRetry={() => void retryFirst()} />
        )}
      </LiveRegion>
      {loading && <LoadingTable />}
      <LiveRegion className="visually-hidden">{loading && TEXT.loading}</LiveRegion>
      {first && entries.length === 0 && (
        <div className={styles.empty}>
          <EmptyState
            title={TEXT.emptyTitle}
            action={<LinkButton href="/">{TEXT.build}</LinkButton>}
          >
            {TEXT.emptyBody}
          </EmptyState>
        </div>
      )}
      {first && entries.length > 0 && (
        <div
          role="table"
          aria-labelledby="my-analyses"
          ref={tableRef}
          tabIndex={-1}
          className={styles.table}
        >
          <TableHead />
          <div role="rowgroup">
            {entries.map((entry) => (
              <Row
                key={entry.id}
                entry={entry}
                timeZone={timeZone}
                linkRef={(link) => {
                  if (link) {
                    links.current.set(entry.id, link)
                  } else {
                    links.current.delete(entry.id)
                  }
                }}
                onOpenFailed={onOpenFailed}
              />
            ))}
          </div>
        </div>
      )}
      {first && history.hasNextPage && (
        <div className={styles.more}>
          <span className={styles.showing}>{showingLine(entries.length, first.total)}</span>
          {!failedMore && (
            <Button loading={history.isFetchingNextPage} onClick={() => void showMore()}>
              {TEXT.more}
            </Button>
          )}
        </div>
      )}
      <div ref={moreAlertRef} className={styles.contents}>
        <LiveRegion className={styles.alert}>
          {failedMore && (
            <FailedAlert retrying={history.isFetchingNextPage} onRetry={() => void showMore()} />
          )}
        </LiveRegion>
      </div>
    </section>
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

function TableHead() {
  return (
    <div role="rowgroup" className={styles.headGroup}>
      <div role="row" className={`${styles.row} ${styles.headRow}`}>
        <span role="columnheader">{TEXT.repository}</span>
        <span role="columnheader">{TEXT.date}</span>
        <span role="columnheader">{TEXT.status}</span>
        <span role="columnheader" className={styles.costHead}>
          {TEXT.cost}
        </span>
      </div>
    </div>
  )
}

interface RowProps {
  entry: HistoryEntry
  timeZone: string | undefined
  linkRef: (link: HTMLAnchorElement | null) => void
  onOpenFailed: (href: string, state: FailedAnalysisState) => void
}

function Row({ entry, timeZone, linkRef, onOpenFailed }: RowProps) {
  const { href, state } = entryLink(entry)
  const slash = entry.repo.indexOf('/')
  const refunded = !entry.free && (entry.state === 'failed' || entry.state === 'cancelled')
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    if (state && opensFailedHere(event, state)) {
      event.preventDefault()
      onOpenFailed(href, state)
    }
  }
  return (
    <div role="row" className={styles.row}>
      <span role="cell" className={styles.repoCell}>
        <a ref={linkRef} href={href} title={entry.repo} className={styles.link} onClick={open}>
          <span className={styles.owner}>{entry.repo.slice(0, slash + 1)}</span>
          {entry.repo.slice(slash + 1)}
        </a>
      </span>
      <span role="cell" className={styles.date}>
        <time dateTime={entry.queuedAt.toISOString()}>{entryDate(entry.queuedAt, timeZone)}</time>
      </span>
      <span role="cell" className={styles.status}>
        <Badge kind="status" status={entry.state} />
      </span>
      <span role="cell" className={refunded ? `${styles.cost} ${styles.refunded}` : styles.cost}>
        {costLabel(entry)}
      </span>
    </div>
  )
}

function LoadingTable() {
  return (
    <div role="table" aria-labelledby="my-analyses" aria-busy="true" className={styles.table}>
      <TableHead />
      <div role="rowgroup" aria-hidden="true">
        {[0, 1, 2].map((row) => (
          <div key={row} className={styles.row}>
            <Skeleton width="60%" height="16px" />
            <Skeleton width="80%" height="14px" />
            <Skeleton width="72px" height="24px" />
            <span className={styles.cost}>
              <Skeleton width="64px" height="14px" />
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}
