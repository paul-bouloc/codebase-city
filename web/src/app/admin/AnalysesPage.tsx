import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { Button } from '../../ui/actions/Button'
import { type DenseColumn, DenseTable } from '../../ui/admin/DenseTable'
import { FilterChip, FilterChips } from '../../ui/admin/FilterChip'
import { FloatingSelect } from '../../ui/admin/FloatingSelect'
import { TableSearch } from '../../ui/admin/TableSearch'
import { pageOf, rangeLabel } from '../../ui/admin/table-sort'
import { type AnalysisStatus, Badge } from '../../ui/display/Badge'
import { pageTitle, usePageFocus, usePageTitle } from '../routes/use-page'
import styles from './AdminPage.module.css'
import analysesStyles from './AnalysesPage.module.css'
import {
  type AdminAnalysis,
  ANALYSIS_STATES,
  type AnalysisPeriod,
  analysesQuery,
} from './analyses-api'
import {
  ACTION_LABELS,
  analysesEmpty,
  costLabel,
  failureLabel,
  freeCostTitle,
  PERIOD_OPTIONS,
  periodScope,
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
  noLauncher: '—',
  showAll: 'Clear filters',
  longer: 'All time',
  failedTitle: 'Analyses couldn’t be loaded.',
  failedBody: 'Nothing was changed. Check the connection, then try again.',
  action: (action: string, repo: string) => `${action} ${repo}`,
}

// Typing pauses this long before the list is asked again.
const SEARCH_DELAY = 250

interface RowActions {
  cancel: (analysis: AdminAnalysis) => void
  retry: (analysis: AdminAnalysis) => void
}

function columns(now: Date, act: RowActions, timeZone?: string): DenseColumn<AdminAnalysis>[] {
  return [
    {
      key: 'repo',
      header: 'Repository',
      width: 'minmax(0, 1.4fr)',
      title: (analysis) => analysis.repo,
      cell: (analysis) => <span className={styles.mono}>{analysis.repo}</span>,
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
      width: '140px',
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
      key: 'cost',
      header: 'Cost',
      width: '74px',
      align: 'end',
      cell: (analysis) =>
        costLabel(analysis) === 'free' ? (
          <span title={freeCostTitle(analysis.cost)}>{costLabel(analysis)}</span>
        ) : (
          costLabel(analysis)
        ),
    },
    {
      key: 'failure',
      header: 'Failure',
      width: '200px',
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
              size="sm"
              aria-label={TEXT.action(ACTION_LABELS[action], analysis.repo)}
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

/** Every analysis, newest first, with the admin's cancel and retry. */
export function AnalysesPage({ now = new Date(), timeZone }: AnalysesPageProps) {
  usePageTitle(pageTitle(TEXT.tab))
  const heading = usePageFocus<HTMLHeadingElement>()
  const [states, setStates] = useState<readonly AnalysisStatus[]>(ANALYSIS_STATES)
  const [period, setPeriod] = useState<AnalysisPeriod>('today')
  const [user, setUser] = useState('')
  const [repo, setRepo] = useState('')
  const settledUser = useDebounced(user, SEARCH_DELAY)
  const settledRepo = useDebounced(repo, SEARCH_DELAY)
  // Either search, once settled, starts again at the first page.
  const [page, setPage] = useSearchPage(`${settledUser}\n${settledRepo}`)
  const filters = { states, period, user: settledUser, repo: settledRepo }
  const list = useQuery(analysesQuery({ ...filters, page }))
  const action = useAnalysisAction()
  const cancelling = useCancelDialog(now)
  // The button of the row acted on: once the list is read again, it is gone (a cancelled analysis
  // has no Cancel), and the page's heading takes the focus back.
  const actedOn = useRef<Element | null>(null)
  const remember = () => {
    actedOn.current = document.activeElement
  }
  const act: RowActions = {
    cancel: (analysis) => {
      remember()
      cancelling.ask(analysis)
    },
    // Pressed twice while the first answer comes: once is enough.
    retry: (analysis) => {
      if (!action.isPending) {
        remember()
        action.mutate({ analysis, action: 'retry' })
      }
    },
  }
  const data = list.data
  useEffect(() => {
    const trigger = actedOn.current
    if (data && trigger && !trigger.isConnected) {
      actedOn.current = null
      if (document.activeElement === document.body || document.activeElement === null) {
        heading.current?.focus()
      }
    }
  }, [data, heading])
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
  const narrowed =
    states.length < ANALYSIS_STATES.length || settledUser.trim() !== '' || settledRepo.trim() !== ''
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
      <DenseTable
        label={TEXT.table}
        columns={columns(now, act, timeZone)}
        rows={data?.analyses ?? []}
        rowKey={(analysis) => String(analysis.id)}
        sort={{ column: 'started', direction: 'descending' }}
        status={tableStatus}
        skeletonRows={8}
        empty={{
          ...empty,
          action:
            states.length === 0 || narrowed ? (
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
          range: rangeLabel(shown, data?.total ?? 0, periodScope(period)),
          hasPrevious: shown.hasPrevious,
          hasNext: shown.hasNext,
          onPrevious: () => setPage(shown.index),
          onNext: () => setPage(shown.index + 2),
        }}
      />
      {cancelling.dialog}
    </>
  )
}
