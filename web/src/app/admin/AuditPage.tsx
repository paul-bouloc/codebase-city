import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Button } from '../../ui/actions/Button'
import { type DenseColumn, DenseTable } from '../../ui/admin/DenseTable'
import { FloatingSelect } from '../../ui/admin/FloatingSelect'
import { TableSearch } from '../../ui/admin/TableSearch'
import { pageOf, rangeLabel } from '../../ui/admin/table-sort'
import { pageTitle, usePageFocus, usePageTitle } from '../routes/use-page'
import styles from './AdminPage.module.css'
import { type AuditBy, type AuditDays, type AuditLine, auditQuery } from './admin-api'
import {
  ACTION_OPTIONS,
  actionLabel,
  auditDate,
  byFromValue,
  byLabel,
  byOptions,
  byValue,
  changeLabel,
  emptyText,
  PERIOD_OPTIONS,
  periodScope,
  targetLabel,
} from './audit-text'
import { useSearchPage } from './search-page'
import { useDebounced } from './use-debounced'

const TEXT = {
  tab: 'Audit log · Admin',
  title: 'Audit log',
  subtitle: 'Every change made from here, and by the system',
  search: 'Search a target',
  action: 'Action',
  by: 'By',
  period: 'Period',
  table: 'Audit log',
  date: 'Date',
  who: 'By',
  what: 'Action',
  target: 'Target',
  change: 'Before → after',
  longest: 'Last 12 months',
  failedTitle: 'The audit log could not be loaded',
  failedBody: 'Nothing was changed. Check the connection, then try again.',
}

// Typing pauses this long before the log is asked again.
const SEARCH_DELAY = 250

function columns(timeZone?: string): DenseColumn<AuditLine>[] {
  return [
    {
      key: 'date',
      header: TEXT.date,
      width: '150px',
      cell: (line) => <time dateTime={line.at.toISOString()}>{auditDate(line.at, timeZone)}</time>,
    },
    {
      key: 'by',
      header: TEXT.who,
      width: '130px',
      title: byLabel,
      cell: (line) => <span className={styles.mono}>{byLabel(line)}</span>,
    },
    {
      key: 'action',
      header: TEXT.what,
      width: '160px',
      title: (line) => actionLabel(line.action),
      cell: (line) => actionLabel(line.action),
    },
    {
      key: 'target',
      header: TEXT.target,
      width: 'minmax(0, 1fr)',
      title: targetLabel,
      cell: (line) => <span className={styles.mono}>{targetLabel(line)}</span>,
    },
    {
      key: 'change',
      header: TEXT.change,
      width: 'minmax(0, 1.3fr)',
      title: changeLabel,
      cell: changeLabel,
    },
  ]
}

interface AuditPageProps {
  // The browser's own by default; fixed by tests.
  timeZone?: string
}

/** Every change made from the admin, and by the system, newest first. Read only. */
export function AuditPage({ timeZone }: AuditPageProps) {
  usePageTitle(pageTitle(TEXT.tab))
  const heading = usePageFocus<HTMLHeadingElement>()
  const [search, setSearch] = useState('')
  const [action, setAction] = useState('')
  const [by, setBy] = useState<AuditBy>({ kind: 'anyone' })
  const [days, setDays] = useState<AuditDays>(7)
  const settledSearch = useDebounced(search, SEARCH_DELAY)
  const [page, setPage] = useSearchPage(settledSearch)
  const filter = { search: settledSearch, action, by, days, page }
  const log = useQuery(auditQuery(filter))
  const data = log.data
  // The actors of the last answer, so the picker keeps its options while the next one comes.
  const actors = data?.actors ?? []
  const shown = pageOf(data?.total ?? 0, (data?.page ?? 1) - 1, data?.pageSize ?? 1)
  // Back to the first page whenever the filter changes.
  const refilter = <T,>(set: (value: T) => void) => {
    return (value: T) => {
      set(value)
      setPage(1)
    }
  }
  // A failed read stays failed while Try again asks again: its button shows the wait.
  const status = log.isError ? 'error' : data ? 'ready' : 'loading'
  const empty = emptyText(settledSearch, days)
  return (
    <>
      <header className={styles.header}>
        <h1 ref={heading} tabIndex={-1} className={styles.title}>
          {TEXT.title}
        </h1>
        <p className={styles.subtitle}>{TEXT.subtitle}</p>
      </header>
      <div className={styles.toolbar}>
        <TableSearch placeholder={TEXT.search} value={search} onChange={setSearch} />
        <FloatingSelect
          label={TEXT.action}
          options={ACTION_OPTIONS}
          value={action}
          onChange={refilter(setAction)}
        />
        <FloatingSelect
          label={TEXT.by}
          options={byOptions(actors, by)}
          value={byValue(by)}
          onChange={refilter((value: string) => setBy(byFromValue(value)))}
        />
        <FloatingSelect
          label={TEXT.period}
          options={PERIOD_OPTIONS}
          value={String(days) as '7' | '30' | '365'}
          onChange={refilter((value: string) => setDays(Number(value) as AuditDays))}
        />
      </div>
      <DenseTable
        label={TEXT.table}
        columns={columns(timeZone)}
        rows={data?.lines ?? []}
        rowKey={(line) => String(line.id)}
        sort={{ column: 'date', direction: 'descending' }}
        status={status}
        empty={{
          ...empty,
          action:
            days === 365 ? undefined : (
              <Button size="sm" onClick={() => refilter(setDays)(365)}>
                {TEXT.longest}
              </Button>
            ),
        }}
        error={{
          title: TEXT.failedTitle,
          text: TEXT.failedBody,
          onRetry: () => void log.refetch(),
          retrying: log.isFetching,
        }}
        footer={{
          range: rangeLabel(shown, data?.total ?? 0, periodScope(days)),
          hasPrevious: shown.hasPrevious,
          hasNext: shown.hasNext,
          onPrevious: () => setPage(shown.index),
          onNext: () => setPage(shown.index + 2),
        }}
      />
    </>
  )
}
