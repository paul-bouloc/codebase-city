import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { Button } from '../../ui/actions/Button'
import { type DenseColumn, DenseTable } from '../../ui/admin/DenseTable'
import { FilterChip, FilterChips } from '../../ui/admin/FilterChip'
import { FloatingSelect } from '../../ui/admin/FloatingSelect'
import { TableSearch } from '../../ui/admin/TableSearch'
import { pageOf } from '../../ui/admin/table-sort'
import { type AnalysisStatus, Badge } from '../../ui/display/Badge'
import { exactCount } from '../../ui/display/count-format'
import { pageTitle, usePageFocus, usePageTitle } from '../routes/use-page'
import { ADMIN_KEY } from '../session/use-session'
import styles from './AdminPage.module.css'
import analysesStyles from './AnalysesPage.module.css'
import {
  type AdminAnalysis,
  ANALYSIS_STATES,
  type AnalysisPeriod,
  analysesQuery,
  analysisHref,
  DEFAULT_PERIOD,
  statesFrom,
} from './analyses-api'
import {
  ACTION_LABELS,
  analysesEmpty,
  analysesRange,
  costLabel,
  failureLabel,
  failuresOnly,
  freeCostTitle,
  narrowed,
  PERIOD_OPTIONS,
  rowAction,
  STATE_LABELS,
  startedLabel,
} from './analyses-text'
import { useSearchPage } from './search-page'
import { useAnalysisAction, useCancelDialog } from './use-analysis-action'
import { useDebounced } from './use-debounced'
import { durationLabel } from './users-text'

const TEXT = {
  tab: 'Analyses · Admin',
  title: 'Analyses',
  subtitle: 'Every analysis, newest first',
  status: 'Status',
  period: 'Period',
  user: 'User',
  repo: 'Repository',
  table: 'Analyses',
  failedTable: 'Failed analyses',
  noLauncher: '—',
  showAll: 'Clear filters',
  longer: 'All time',
  failedTitle: 'Analyses couldn’t be loaded.',
  failedBody: 'Nothing was changed. Check the connection, then try again.',
  action: (action: string, analysis: Pick<AdminAnalysis, 'repo' | 'sha'>) =>
    `${action} ${analysis.repo} ${analysis.sha.slice(0, 7)}`,
}

// Typing pauses this long before the list is asked again.
const SEARCH_DELAY = 250

interface RowActions {
  cancel: (analysis: AdminAnalysis) => void
  retry: (analysis: AdminAnalysis) => void
  // The row whose action is under way, if any.
  pending: number | null
}

function columns(now: Date, act: RowActions, timeZone?: string): DenseColumn<AdminAnalysis>[] {
  return [
    {
      key: 'repo',
      header: 'Repository',
      width: 'minmax(0, 1.4fr)',
      title: (analysis) => analysis.repo,
      cell: (analysis) => (
        <Link to={analysisHref(analysis.id)} className={`${styles.mono} ${styles.link}`}>
          {analysis.repo}
        </Link>
      ),
    },
    {
      key: 'commit',
      header: 'Commit',
      width: '74px',
      title: (analysis) => analysis.sha,
      cell: (analysis) => <span className={styles.mono}>{analysis.sha.slice(0, 7)}</span>,
    },
    {
      key: 'launcher',
      header: 'Started by',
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
    {
      key: 'files',
      header: 'Files',
      width: '70px',
      align: 'end',
      cell: (analysis) => (analysis.files === null ? '—' : exactCount(analysis.files)),
    },
    {
      key: 'cost',
      header: 'Cost',
      width: '74px',
      align: 'end',
      cell: (analysis) => {
        const cost = costLabel(analysis)
        if (cost !== 'free') {
          return cost
        }
        const meaning = freeCostTitle(analysis.cost)
        return (
          <span title={meaning}>
            {cost}
            <span className="visually-hidden">. {meaning}</span>
          </span>
        )
      },
    },
    {
      key: 'failure',
      header: 'Failure',
      width: '160px',
      title: failureLabel,
      cell: failureLabel,
    },
    {
      key: 'action',
      header: '',
      width: '84px',
      align: 'end',
      cell: (analysis) => {
        const action = rowAction(analysis)
        return (
          action && (
            <Button
              // A new button when the action changes: a Cancel that had the focus never turns
              // into a Retry under it.
              key={action}
              size="sm"
              aria-label={TEXT.action(ACTION_LABELS[action], analysis)}
              loading={act.pending === analysis.id}
              onClick={() => act[action](analysis)}
            >
              {ACTION_LABELS[action]}
            </Button>
          )
        )
      },
    },
  ]
}

interface AnalysesPageProps {
  // Fixed by tests.
  now?: Date
  timeZone?: string
}

/**
 * Every analysis, newest first, with the admin's cancel and retry. An address with a `status`
 * starts on those only; the filters then change without it.
 */
export function AnalysesPage({ now = new Date(), timeZone }: AnalysesPageProps) {
  usePageTitle(pageTitle(TEXT.tab))
  const heading = usePageFocus<HTMLHeadingElement>()
  const [params] = useSearchParams()
  const [states, setStates] = useState(() => statesFrom(params.get('status')))
  const [period, setPeriod] = useState<AnalysisPeriod>(DEFAULT_PERIOD)
  const [user, setUser] = useState('')
  const [repo, setRepo] = useState('')
  const settledUser = useDebounced(user, SEARCH_DELAY)
  const settledRepo = useDebounced(repo, SEARCH_DELAY)
  // Either search, once settled, starts again at the first page.
  const [page, setPage] = useSearchPage(`${settledUser}\n${settledRepo}`)
  const filters = { states, period, user: settledUser, repo: settledRepo }
  const list = useQuery(analysesQuery({ ...filters, page }))
  const data = list.data
  const client = useQueryClient()
  const action = useAnalysisAction()
  const cancelling = useCancelDialog(now, data?.analyses)
  // The last element of the table to have the focus. Once the list is read again, or the cancel
  // dialog closes, it may be gone (a cancelled analysis has no Cancel, a refresh ends a build):
  // the page's heading then takes the focus back rather than leaving it on nothing.
  const lastFocused = useRef<Element | null>(null)
  // The button pressed, even where focus events do not come (a page without the focus).
  const remember = () => {
    lastFocused.current = document.activeElement
  }
  const act: RowActions = {
    cancel: (analysis) => {
      remember()
      cancelling.ask(analysis)
    },
    // Pressed twice while the first answer comes: once is enough, and its button says it works.
    retry: (analysis) => {
      if (!action.isPending) {
        remember()
        action.mutate({ analysis, action: 'retry' })
      }
    },
    pending: action.isPending ? (action.variables?.analysis.id ?? null) : null,
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new reading of the list may take the focused button away
  useEffect(() => {
    const gone = lastFocused.current && !lastFocused.current.isConnected
    const lost = document.activeElement === document.body || document.activeElement === null
    if (!cancelling.open && gone && lost) {
      lastFocused.current = null
      heading.current?.focus()
    }
  }, [data, cancelling.open, heading])
  // The rail counts the builds: read it again when the list sees that count change.
  const underWay = data?.analyses.filter(
    (analysis) => analysis.state === 'queued' || analysis.state === 'building',
  ).length
  useEffect(() => {
    if (underWay !== undefined) {
      void client.invalidateQueries({ queryKey: [...ADMIN_KEY, 'me'] })
    }
  }, [underWay, client])
  const refilter = <T,>(set: (value: T) => void) => {
    return (value: T) => {
      set(value)
      setPage(1)
    }
  }
  const toggle = (state: AnalysisStatus, pressed: boolean) => {
    refilter(setStates)(pressed ? [...states, state] : states.filter((chosen) => chosen !== state))
  }
  const clearFilters = () => {
    setStates(ANALYSIS_STATES)
    setUser('')
    setRepo('')
    setPage(1)
  }
  const shown = pageOf(data?.total ?? 0, (data?.page ?? 1) - 1, data?.pageSize ?? 1)
  const tableStatus = list.isError ? 'error' : data ? 'ready' : 'loading'
  const empty = analysesEmpty(filters)
  return (
    <>
      <header className={styles.header}>
        <h1 ref={heading} tabIndex={-1} className={styles.title}>
          {TEXT.title}
        </h1>
        <p className={styles.subtitle}>{TEXT.subtitle}</p>
      </header>
      <div className={styles.toolbar}>
        <FilterChips label={TEXT.status}>
          {ANALYSIS_STATES.map((state) => (
            <FilterChip
              key={state}
              pressed={states.includes(state)}
              onChange={(pressed) => toggle(state, pressed)}
            >
              {STATE_LABELS[state]}
            </FilterChip>
          ))}
        </FilterChips>
        <FloatingSelect
          label={TEXT.period}
          options={PERIOD_OPTIONS}
          value={period}
          onChange={refilter(setPeriod)}
        />
        <div className={analysesStyles.searches}>
          <TableSearch placeholder={TEXT.user} value={user} onChange={setUser} />
          <TableSearch placeholder={TEXT.repo} value={repo} onChange={setRepo} />
        </div>
      </div>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: only notes where the focus was */}
      <div
        onFocus={(event) => {
          lastFocused.current = event.target
        }}
      >
        <DenseTable
          label={failuresOnly(filters) ? TEXT.failedTable : TEXT.table}
          columns={columns(now, act, timeZone)}
          rows={data?.analyses ?? []}
          rowKey={(analysis) => String(analysis.id)}
          sort={{ column: 'started', direction: 'descending' }}
          status={tableStatus}
          skeletonRows={8}
          empty={{
            ...empty,
            action: narrowed(filters) ? (
              <Button size="sm" onClick={clearFilters}>
                {TEXT.showAll}
              </Button>
            ) : period !== 'all' ? (
              <Button size="sm" onClick={() => refilter(setPeriod)('all')}>
                {TEXT.longer}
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
            range: analysesRange(shown, data?.total ?? 0, filters),
            hasPrevious: shown.hasPrevious,
            hasNext: shown.hasNext,
            onPrevious: () => setPage(shown.index),
            onNext: () => setPage(shown.index + 2),
          }}
        />
      </div>
      {cancelling.dialog}
    </>
  )
}
