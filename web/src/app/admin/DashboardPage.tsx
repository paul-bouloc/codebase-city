import { useQuery, useQueryClient } from '@tanstack/react-query'
import { type RefObject, useEffect, useId, useRef, useState } from 'react'
import { Link } from 'react-router'
import { Button } from '../../ui/actions/Button'
import { LinkButton } from '../../ui/actions/LinkButton'
import { AlertBanner, AlertBanners } from '../../ui/admin/AlertBanner'
import { type DenseColumn, DenseTable } from '../../ui/admin/DenseTable'
import { LineChart } from '../../ui/admin/LineChart'
import { Meter } from '../../ui/admin/Meter'
import { StatTile } from '../../ui/admin/StatTile'
import { Badge } from '../../ui/display/Badge'
import { exactCount } from '../../ui/display/count-format'
import { InlineAlert } from '../../ui/feedback/InlineAlert'
import { LiveRegion } from '../../ui/feedback/LiveRegion'
import { Skeleton } from '../../ui/feedback/Skeleton'
import { pageTitle, usePageFocus, usePageTitle } from '../routes/use-page'
import { ADMIN_KEY } from '../session/use-session'
import styles from './AdminPage.module.css'
import { AdminNotFoundError } from './admin-api'
import { type AdminAnalysis, analysisHref, FAILURES_HREF } from './analyses-api'
import { startedLabel } from './analyses-text'
import { byteSize } from './analysis-detail-text'
import dashboardStyles from './DashboardPage.module.css'
import { type Dashboard, type DashboardDay, dashboardQuery } from './dashboard-api'
import {
  alertsOf,
  analysesSeries,
  citiesStored,
  cpuSeries,
  type DashboardAlert,
  dayLabel,
  failedContext,
  failureBreakdown,
  failuresSeries,
  failuresTotal,
  limitContext,
  lineContext,
  newAlerts,
  signUpsContext,
  timeLabel,
  todayHeading,
  volumeUsed,
  weekTicks,
  worstDay,
} from './dashboard-text'
import { cpuLabel, durationLabel } from './users-text'

const TEXT = {
  tab: 'Dashboard · Admin',
  title: 'Dashboard',
  loading: 'The state of the site',
  updated: (time: string) => `Updated live · ${time}`,
  // Not live any more.
  updatedAt: (time: string) => `Updated at ${time}`,
  alerts: 'Alerts',
  openAnalysis: 'Open analysis',
  seeFailures: 'See failures',
  settings: 'Settings',
  analysesToday: 'Analyses today',
  analysesMeter: 'Analyses today, of the daily site limit',
  inProgress: 'In progress',
  building: 'building',
  failedToday: 'Failed today',
  cpuToday: 'CPU today',
  usersToday: 'Users today',
  active: 'active',
  lastDays: 'Last 30 days',
  siteLimit: (limit: number) => `site limit ${exactCount(limit)}`,
  daysTable: 'Last 30 days',
  storage: 'Storage',
  cities: 'Cities',
  database: 'Database',
  volumeMeter: 'Size of the database, of its volume',
  volumeNote: 'The logs of the database, up to about 1 GB, take room on the volume too.',
  latest: 'Latest analyses',
  allAnalyses: 'All analyses',
  noLauncher: '—',
  noneTitle: 'No analyses yet',
  noneText: 'Analyses show here as people build cities.',
  failedTitle: 'The dashboard couldn’t be loaded.',
  failedBody: 'Nothing was changed. Check the connection, then try again.',
  staleTitle: 'The dashboard couldn’t be refreshed.',
  staleBody: (time: string) => `These numbers are from ${time}.`,
  tryAgain: 'Try again',
}

interface DashboardPageProps {
  // Fixed by tests.
  timeZone?: string
}

/** The state of the site: what needs a hand, today, the last 30 days, and what is stored. */
export function DashboardPage({ timeZone }: DashboardPageProps) {
  usePageTitle(pageTitle(TEXT.tab))
  const heading = usePageFocus<HTMLHeadingElement>()
  const query = useQuery(dashboardQuery())
  const client = useQueryClient()
  const page = query.data
  // The rail counts builds, cities and users: read it again when they change here.
  const counted = page && `${page.line.building} ${page.storage.cities} ${page.signedUp}`
  useEffect(() => {
    if (counted !== undefined) {
      void client.invalidateQueries({ queryKey: [...ADMIN_KEY, 'me'] })
    }
  }, [counted, client])
  // Refused rather than failed: the rights or the session are gone, which the whole admin must know.
  const refused = query.error instanceof AdminNotFoundError ? query.error : null
  useEffect(() => {
    if (refused) {
      void client.invalidateQueries({ queryKey: [...ADMIN_KEY, 'me'] })
    }
  }, [refused, client])
  useKeptFocus(heading, `${query.dataUpdatedAt} ${query.status}`)
  // Says it works only when asked to, not at each reading of its own.
  const [retrying, setRetrying] = useState(false)
  const retry = () => {
    setRetrying(true)
    void query.refetch().finally(() => setRetrying(false))
  }
  const failed = query.isError && (
    <InlineAlert
      tone="error"
      title={page ? TEXT.staleTitle : TEXT.failedTitle}
      action={
        <Button size="sm" loading={retrying} onClick={retry}>
          {TEXT.tryAgain}
        </Button>
      }
    >
      {page ? TEXT.staleBody(timeLabel(page.at, timeZone)) : TEXT.failedBody}
    </InlineAlert>
  )
  return (
    <>
      <header className={styles.header}>
        <h1 ref={heading} tabIndex={-1} className={styles.title}>
          {TEXT.title}
        </h1>
        <p className={styles.subtitle}>
          {page
            ? (query.isError ? TEXT.updatedAt : TEXT.updated)(timeLabel(page.at, timeZone))
            : TEXT.loading}
        </p>
      </header>
      <LiveRegion className={failed ? undefined : dashboardStyles.silent}>{failed}</LiveRegion>
      {page ? <DashboardBody page={page} timeZone={timeZone} /> : !query.isError && <Loading />}
    </>
  )
}

/**
 * A reading may take the focused element away: an alert and its link, an analysis no longer among
 * the latest, the button of a failure that is over. The heading then takes the focus back rather
 * than leaving it on nothing.
 */
function useKeptFocus(heading: RefObject<HTMLElement | null>, reading: string) {
  const last = useRef<Element | null>(null)
  useEffect(() => {
    const remember = (event: FocusEvent) => {
      last.current = event.target instanceof Element ? event.target : null
    }
    document.addEventListener('focusin', remember)
    return () => document.removeEventListener('focusin', remember)
  }, [])
  // biome-ignore lint/correctness/useExhaustiveDependencies: each reading may take the focused element away
  useEffect(() => {
    const lost = document.activeElement === document.body || document.activeElement === null
    if (last.current && !last.current.isConnected && lost) {
      last.current = null
      heading.current?.focus({ preventScroll: true })
    }
  }, [reading, heading])
}

function Loading() {
  return (
    <div className={dashboardStyles.loading} aria-busy="true">
      <Skeleton width="100%" height="132px" />
      <Skeleton width="100%" height="240px" />
      <Skeleton width="100%" height="220px" />
    </div>
  )
}

interface DashboardBodyProps {
  page: Dashboard
  timeZone?: string
}

function DashboardBody({ page, timeZone }: DashboardBodyProps) {
  const alerts = alertsOf(page, timeZone)
  const { today } = page
  const todayId = useId()
  return (
    <>
      <NewAlerts alerts={alerts} at={page.at} />
      {alerts.length > 0 && (
        <section aria-label={TEXT.alerts}>
          <AlertBanners>
            {alerts.map((alert) => (
              <AlertBanner
                key={alert.key}
                tone={alert.tone}
                fact={alert.fact}
                action={<AlertAction alert={alert} page={page} />}
              >
                {alert.detail}
              </AlertBanner>
            ))}
          </AlertBanners>
        </section>
      )}
      <section aria-labelledby={todayId} className={dashboardStyles.section}>
        <h2 id={todayId} className={`eyebrow-mono ${dashboardStyles.eyebrow}`}>
          {todayHeading(today.day)}
        </h2>
        <div className={dashboardStyles.tiles}>
          <StatTile
            label={TEXT.analysesToday}
            value={exactCount(today.units)}
            unit={`/ ${exactCount(page.siteLimit)}`}
            context={limitContext(page, timeZone)}
            meter={{ value: today.units, max: page.siteLimit, label: TEXT.analysesMeter }}
          />
          <StatTile
            label={TEXT.inProgress}
            value={exactCount(page.line.building)}
            unit={TEXT.building}
            context={lineContext(page.line)}
          />
          <StatTile
            label={TEXT.failedToday}
            value={exactCount(failuresTotal(today.failures))}
            breakdown={failureBreakdown(today.failures)}
            context={failedContext(today)}
          />
          <StatTile label={TEXT.cpuToday} value={cpuLabel(today.cpuMs)} />
          <StatTile
            label={TEXT.usersToday}
            value={exactCount(page.active)}
            unit={TEXT.active}
            context={signUpsContext(page.signedUp)}
          />
        </div>
      </section>
      <LastDays days={page.days} siteLimit={page.siteLimit} />
      <div className={dashboardStyles.cards}>
        <Storage storage={page.storage} />
        <Latest analyses={page.latest} now={page.at} timeZone={timeZone} />
      </div>
    </>
  )
}

/** Tells screen readers of an alert a refresh brought; those there on arrival are read in place. */
function NewAlerts({ alerts, at }: { alerts: readonly DashboardAlert[]; at: Date }) {
  const [message, setMessage] = useState('')
  const known = useRef<readonly DashboardAlert[] | null>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: compared once at each reading of the page
  useEffect(() => {
    const told = newAlerts(known.current, alerts)
    known.current = alerts
    // Emptied when there is nothing new: neither read later as if it still held, nor silent when the
    // same alert comes back.
    setMessage(told)
  }, [at])
  return (
    <LiveRegion className="visually-hidden">
      <p>{message}</p>
    </LiveRegion>
  )
}

function AlertAction({ alert, page }: { alert: DashboardAlert; page: Dashboard }) {
  if (alert.key === 'limit') {
    return (
      <LinkButton size="sm" href="/admin/settings">
        {TEXT.settings}
      </LinkButton>
    )
  }
  if (alert.key === 'failing') {
    return (
      <LinkButton size="sm" href={FAILURES_HREF}>
        {TEXT.seeFailures}
      </LinkButton>
    )
  }
  return (
    page.alerts.stuck && (
      <LinkButton size="sm" href={analysisHref(page.alerts.stuck.id)}>
        {TEXT.openAnalysis}
      </LinkButton>
    )
  )
}

const DAY_COLUMNS: DenseColumn<DashboardDay>[] = [
  { key: 'day', header: 'Day', width: 'minmax(0, 1fr)', cell: (day) => dayLabel(day.day) },
  {
    key: 'analyses',
    header: 'Analyses',
    width: '120px',
    align: 'end',
    cell: (day) => exactCount(day.units),
  },
  {
    key: 'launched',
    header: 'Launched',
    width: '120px',
    align: 'end',
    cell: (day) => exactCount(day.launched),
  },
  { key: 'cpu', header: 'CPU', width: '140px', align: 'end', cell: (day) => cpuLabel(day.cpuMs) },
  {
    key: 'failures',
    header: 'Failures',
    width: '120px',
    align: 'end',
    cell: (day) => exactCount(failuresTotal(day.failures)),
  },
]

/** The three charts, and one table for the numbers of all three. */
function LastDays({ days, siteLimit }: { days: readonly DashboardDay[]; siteLimit: number }) {
  const [open, setOpen] = useState(false)
  const headingId = useId()
  const tableId = useId()
  const table = { id: tableId, open, onToggle: () => setOpen(!open) }
  const ticks = weekTicks(days)
  return (
    <section aria-labelledby={headingId} className={dashboardStyles.section}>
      <h2 id={headingId} className={`eyebrow-mono ${dashboardStyles.eyebrow}`}>
        {TEXT.lastDays}
      </h2>
      <div className={dashboardStyles.charts}>
        <LineChart
          {...analysesSeries(days)}
          ticks={ticks}
          reference={{ value: siteLimit, label: TEXT.siteLimit(siteLimit) }}
          table={table}
        />
        <LineChart {...cpuSeries(days)} ticks={ticks} table={table} />
        <LineChart
          {...failuresSeries(days)}
          ticks={ticks}
          annotation={worstDay(days)}
          table={table}
        />
      </div>
      {open && (
        <div id={tableId}>
          <DenseTable
            label={TEXT.daysTable}
            columns={DAY_COLUMNS}
            rows={[...days].reverse()}
            rowKey={(day) => day.day}
            empty={{ title: TEXT.noneTitle, text: TEXT.noneText }}
          />
        </div>
      )}
    </section>
  )
}

function Storage({ storage }: { storage: Dashboard['storage'] }) {
  const headingId = useId()
  const { databaseBytes, volumeBytes } = storage
  return (
    <section aria-labelledby={headingId} className={dashboardStyles.card}>
      <div className={dashboardStyles.cardHead}>
        <h2 id={headingId} className={dashboardStyles.cardTitle}>
          {TEXT.storage}
        </h2>
        <Link to="/admin/cities" className={dashboardStyles.cardLink}>
          {TEXT.cities}
        </Link>
      </div>
      <p className={dashboardStyles.size}>
        <span className={dashboardStyles.sizeLabel}>{TEXT.database}</span> {byteSize(databaseBytes)}
      </p>
      {volumeBytes !== null && (
        <>
          <Meter value={databaseBytes} max={volumeBytes} label={TEXT.volumeMeter} />
          <p className={dashboardStyles.note} title={TEXT.volumeNote}>
            {volumeUsed(databaseBytes, volumeBytes)}
            <span className="visually-hidden">. {TEXT.volumeNote}</span>
          </p>
        </>
      )}
      <p className={dashboardStyles.note}>{citiesStored(storage)}</p>
    </section>
  )
}

function latestColumns(now: Date, timeZone?: string): DenseColumn<AdminAnalysis>[] {
  return [
    {
      key: 'repo',
      header: 'Analysis',
      width: 'minmax(0, 1fr)',
      title: (analysis) => analysis.repo,
      cell: (analysis) => (
        <Link to={analysisHref(analysis.id)} className={`${styles.mono} ${styles.link}`}>
          {analysis.repo}
        </Link>
      ),
    },
    {
      key: 'launcher',
      header: 'By',
      width: '120px',
      title: (analysis) => analysis.launcher ?? '',
      cell: (analysis) => (
        <span className={styles.mono}>{analysis.launcher ?? TEXT.noLauncher}</span>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      width: '108px',
      cell: (analysis) => <Badge kind="status" status={analysis.state} />,
    },
    {
      key: 'started',
      header: 'Started',
      width: '78px',
      cell: (analysis) => (
        <time dateTime={analysis.queuedAt.toISOString()}>
          {startedLabel(analysis.queuedAt, now, timeZone)}
        </time>
      ),
    },
    {
      key: 'duration',
      header: 'Duration',
      width: '70px',
      align: 'end',
      cell: (analysis) => durationLabel(analysis.durationMs),
    },
  ]
}

interface LatestProps {
  analyses: readonly AdminAnalysis[]
  now: Date
  timeZone?: string
}

function Latest({ analyses, now, timeZone }: LatestProps) {
  const headingId = useId()
  return (
    <section aria-labelledby={headingId} className={dashboardStyles.card}>
      <div className={dashboardStyles.cardHead}>
        <h2 id={headingId} className={dashboardStyles.cardTitle}>
          {TEXT.latest}
        </h2>
        <Link to="/admin/analyses" className={dashboardStyles.cardLink}>
          {TEXT.allAnalyses}
        </Link>
      </div>
      <DenseTable
        label={TEXT.latest}
        columns={latestColumns(now, timeZone)}
        rows={analyses}
        rowKey={(analysis) => String(analysis.id)}
        sort={{ column: 'started', direction: 'descending' }}
        empty={{ title: TEXT.noneTitle, text: TEXT.noneText }}
      />
    </section>
  )
}
