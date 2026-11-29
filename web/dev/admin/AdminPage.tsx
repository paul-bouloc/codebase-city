import { useEffect, useMemo, useState } from 'react'
import { Avatar } from '../../src/ui/account/Avatar'
import { Button } from '../../src/ui/actions/Button'
import { SegmentedControl } from '../../src/ui/actions/SegmentedControl'
import { AdminNav } from '../../src/ui/admin/AdminNav'
import { type DenseColumn, DenseTable } from '../../src/ui/admin/DenseTable'
import { FilterChip, FilterChips } from '../../src/ui/admin/FilterChip'
import { FloatingSelect } from '../../src/ui/admin/FloatingSelect'
import { TableSearch } from '../../src/ui/admin/TableSearch'
import { matchesSearch, passesChips, toggleChip } from '../../src/ui/admin/table-filter'
import {
  nextSort,
  pageOf,
  rangeLabel,
  type SortState,
  sortRows,
} from '../../src/ui/admin/table-sort'
import { type AnalysisStatus, Badge } from '../../src/ui/display/Badge'
import { Toggle } from '../city-ui/Toggle'
import styles from './AdminPage.module.css'
import { ACCOUNT, NAV_ITEMS, type SampleUser, USERS } from './admin-samples'
import { MeasuresSection } from './MeasuresSection'
import { OrderSection } from './OrderSection'
import { SettingsSection } from './SettingsSection'
import { TimelineSection } from './TimelineSection'

const PAGE_SIZE = 8
// The row shown selected when asked, on the first page in the first sort.
const SELECTED = 'hedy-lamarr'

type TableState = 'live' | 'loading' | 'error'
type StatusFilter = 'all' | 'active' | 'blocked'
type Period = 'today' | 'week' | 'month'

const STATUSES: AnalysisStatus[] = ['queued', 'building', 'done', 'failed', 'cancelled']
const STATUS_LABELS: Record<AnalysisStatus, string> = {
  queued: 'Queued',
  building: 'Building',
  done: 'Done',
  failed: 'Failed',
  cancelled: 'Cancelled',
}

const COLUMNS: DenseColumn<SampleUser>[] = [
  {
    key: 'login',
    header: 'User',
    width: 'minmax(0, 2fr)',
    firstSort: 'ascending',
    title: (user) => user.login,
    cell: (user) => (
      <span className={styles.user}>
        <Avatar login={user.login} size={32} />
        <span className={styles.login}>{user.login}</span>
      </span>
    ),
  },
  {
    key: 'status',
    header: 'Status',
    width: '96px',
    cell: (user) => <Badge kind="user" status={user.status} />,
  },
  {
    key: 'analyses',
    header: 'Analyses today',
    width: '120px',
    align: 'end',
    firstSort: 'descending',
    cell: (user) => user.analysesToday,
  },
  {
    key: 'quota',
    header: 'Quota',
    width: '80px',
    align: 'end',
    cell: (user) => user.quota ?? 'default',
  },
  {
    key: 'joined',
    header: 'Joined',
    width: '104px',
    firstSort: 'descending',
    cell: (user) => user.joined,
  },
  {
    key: 'actions',
    header: 'Actions',
    width: '96px',
    align: 'end',
    cell: (user) =>
      user.status === 'blocked' ? (
        <Button size="sm">Unblock</Button>
      ) : (
        <Button size="sm" variant="dangerQuiet">
          Block…
        </Button>
      ),
  },
]

const SORT_VALUES: Record<string, (user: SampleUser) => string | number> = {
  login: (user) => user.login,
  analyses: (user) => user.analysesToday,
  joined: (user) => user.joined,
}

// The page shown in the rail follows the address's hash, so the links can be tried.
function useHashKey(fallback: string): string {
  const [key, setKey] = useState(() => window.location.hash.slice(1) || fallback)
  useEffect(() => {
    const onChange = () => setKey(window.location.hash.slice(1) || fallback)
    window.addEventListener('hashchange', onChange)
    return () => window.removeEventListener('hashchange', onChange)
  }, [fallback])
  return key
}

export function AdminPage() {
  const current = useHashKey('users')
  const [tableState, setTableState] = useState<TableState>('live')
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [period, setPeriod] = useState<Period>('today')
  const [sort, setSort] = useState<SortState | null>({
    column: 'analyses',
    direction: 'descending',
  })
  const [pageIndex, setPageIndex] = useState(0)
  const [showSelected, setShowSelected] = useState(false)
  const [chips, setChips] = useState<AnalysisStatus[]>(['failed'])
  const [retrying, setRetrying] = useState(false)

  const filtered = useMemo(() => {
    const kept = USERS.filter(
      (user) =>
        matchesSearch(search, user.login) &&
        (statusFilter === 'all' || user.status === statusFilter),
    )
    const sortValue = sort ? SORT_VALUES[sort.column] : undefined
    return sort && sortValue ? sortRows(kept, sortValue, sort.direction) : kept
  }, [search, statusFilter, sort])

  const page = pageOf(filtered.length, pageIndex, PAGE_SIZE)
  const rows = filtered.slice(page.start, page.end)

  const retry = () => {
    setRetrying(true)
    window.setTimeout(() => {
      setRetrying(false)
      setTableState('live')
    }, 1200)
  }

  return (
    <div className={styles.layout}>
      <AdminNav
        items={NAV_ITEMS}
        current={current}
        publicHref="#public"
        account={ACCOUNT}
        onSignOut={() => window.alert('Sign out')}
      />

      <main className={styles.main}>
        <header className={styles.header}>
          <h1 className={styles.title}>Admin components</h1>
          <p className={styles.subtitle}>
            To compare with the “DS · Components 10 · Admin additions” board. Samples only: nothing
            reaches a server. The rail's links change the current page.
          </p>
        </header>

        <section className={styles.section} aria-labelledby="table-title">
          <h2 id="table-title" className="eyebrow-mono">
            Dense table and its controls
          </h2>
          <div className={styles.devTools}>
            <SegmentedControl
              label="Table state (development)"
              options={[
                { value: 'live', label: 'Live' },
                { value: 'loading', label: 'Loading' },
                { value: 'error', label: 'Error' },
              ]}
              value={tableState}
              onChange={setTableState}
              size="sm"
            />
            <Toggle
              label={`Select ${SELECTED}`}
              checked={showSelected}
              onChange={setShowSelected}
            />
            <span className={styles.hint}>Empty: search “zz”.</span>
          </div>
          <div className={styles.toolbar}>
            <TableSearch
              placeholder="Search by login"
              value={search}
              onChange={(value) => {
                setSearch(value)
                setPageIndex(0)
              }}
            />
            <SegmentedControl
              label="Status"
              options={[
                { value: 'all', label: 'All' },
                { value: 'active', label: 'Active' },
                { value: 'blocked', label: 'Blocked' },
              ]}
              value={statusFilter}
              onChange={(value) => {
                setStatusFilter(value)
                setPageIndex(0)
              }}
              size="sm"
            />
            <FloatingSelect
              label="Period"
              options={[
                { value: 'today', label: 'Today' },
                { value: 'week', label: 'Last 7 days' },
                { value: 'month', label: 'Last 30 days' },
              ]}
              value={period}
              onChange={setPeriod}
            />
          </div>
          <DenseTable
            label="Users"
            columns={COLUMNS}
            rows={rows}
            rowKey={(user) => user.login}
            sort={sort}
            onSort={(column) => {
              const first = COLUMNS.find((item) => item.key === column)?.firstSort
              setSort((before) => nextSort(before, column, first))
              setPageIndex(0)
            }}
            selectedKey={showSelected ? SELECTED : undefined}
            status={tableState === 'live' ? 'ready' : tableState}
            empty={{
              title: `No user matches “${search}”`,
              text: 'Check the spelling, or clear the search to see every user.',
              action: (
                <Button size="sm" onClick={() => setSearch('')}>
                  Clear the search
                </Button>
              ),
            }}
            error={{
              title: 'The users could not be loaded',
              text: 'Nothing was changed. Check the connection, then try again.',
              onRetry: retry,
              retrying,
            }}
            footer={{
              range: rangeLabel(page, filtered.length, period === 'today' ? 'today' : undefined),
              hasPrevious: page.hasPrevious,
              hasNext: page.hasNext,
              onPrevious: () => setPageIndex(page.index - 1),
              onNext: () => setPageIndex(page.index + 1),
            }}
          />
        </section>

        <section className={styles.section} aria-labelledby="chips-title">
          <h2 id="chips-title" className="eyebrow-mono">
            Status chips and pickers
          </h2>
          <div className={styles.toolbar}>
            <FilterChips label="Status">
              {STATUSES.map((status) => (
                <FilterChip
                  key={status}
                  pressed={chips.includes(status)}
                  onChange={() => setChips((before) => toggleChip(before, status, STATUSES))}
                >
                  {STATUS_LABELS[status]}
                </FilterChip>
              ))}
            </FilterChips>
            <FloatingSelect
              label="Action"
              options={[
                { value: 'all', label: 'All actions' },
                { value: 'block', label: 'Block' },
                { value: 'purge', label: 'Purge' },
              ]}
              value="all"
              onChange={() => {}}
            />
            <FloatingSelect
              label="By"
              options={[
                { value: 'anyone', label: 'Anyone' },
                { value: 'theo', label: 'theo-marchand' },
              ]}
              value="anyone"
              onChange={() => {}}
            />
          </div>
          <p className={styles.hint}>
            Shown:{' '}
            {STATUSES.filter((status) => passesChips(chips, status))
              .map((status) => STATUS_LABELS[status])
              .join(', ')}
          </p>
        </section>

        <section className={styles.section} aria-labelledby="badges-title">
          <h2 id="badges-title" className="eyebrow-mono">
            Badges
          </h2>
          <div className={styles.row}>
            <Badge kind="user" status="active" />
            <Badge kind="user" status="blocked" />
            {STATUSES.map((status) => (
              <Badge key={status} kind="status" status={status} />
            ))}
          </div>
        </section>

        <section className={styles.section} aria-labelledby="buttons-title">
          <h2 id="buttons-title" className="eyebrow-mono">
            Small buttons
          </h2>
          <div className={styles.row}>
            <Button size="sm" icon="refresh">
              Retry
            </Button>
            <Button size="sm" variant="primary">
              Save quota
            </Button>
            <Button size="sm" variant="dangerQuiet">
              Cancel
            </Button>
            <Button size="sm" variant="dangerQuiet">
              Block…
            </Button>
            <Button size="sm" loading loadingLabel="Retrying…">
              Retry
            </Button>
            <Button size="sm" disabled>
              Previous
            </Button>
          </div>
        </section>

        <MeasuresSection />
        <OrderSection />
        <TimelineSection />
        <SettingsSection />
      </main>
    </div>
  )
}
