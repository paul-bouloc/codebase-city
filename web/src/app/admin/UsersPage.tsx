import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { Avatar } from '../../ui/account/Avatar'
import { Button } from '../../ui/actions/Button'
import { SegmentedControl } from '../../ui/actions/SegmentedControl'
import { type DenseColumn, DenseTable } from '../../ui/admin/DenseTable'
import { RowMenu, type RowMenuItem } from '../../ui/admin/RowMenu'
import { TableSearch } from '../../ui/admin/TableSearch'
import { nextSort, pageOf, rangeLabel, type SortState } from '../../ui/admin/table-sort'
import { Badge } from '../../ui/display/Badge'
import { pageTitle, usePageFocus, usePageTitle } from '../routes/use-page'
import styles from './AdminPage.module.css'
import { useSearchPage } from './search-page'
import usersStyles from './UsersPage.module.css'
import { useDebounced } from './use-debounced'
import { useBlockDialog, useUserAction } from './use-user-action'
import { type AdminUser, type UserSort, type UserStatusFilter, usersQuery } from './users-api'
import {
  atLimit,
  cpuLabel,
  lastSeenLabel,
  quotaLabel,
  signedUpDate,
  usersEmpty,
  usersSummary,
} from './users-text'

const TEXT = {
  tab: 'Users · Admin',
  title: 'Users',
  subtitle: 'Everyone who signed in with GitHub',
  search: 'Search by login',
  status: 'Status',
  table: 'Users',
  last90: 'Total and CPU: last 90 days',
  clear: 'Clear search',
  showAll: 'Show all users',
  failedTitle: 'Users couldn’t be loaded.',
  failedBody: 'Nothing was changed. Check the connection, then try again.',
  actions: (login: string) => `Actions for ${login}`,
  block: 'Block…',
  unblock: 'Unblock',
  reset: 'Reset today’s usage',
  quota: 'Change quota',
  github: 'GitHub profile',
}

const STATUS_OPTIONS = [
  { value: 'all', label: 'All' },
  { value: 'active', label: 'Active' },
  { value: 'blocked', label: 'Blocked' },
] as const

// Typing pauses this long before the list is asked again.
const SEARCH_DELAY = 250

/** The address of a user's page. */
export function userHref(login: string): string {
  return `/admin/users/${encodeURIComponent(login)}`
}

export function githubHref(login: string): string {
  return `https://github.com/${encodeURIComponent(login)}`
}

interface UserMenuActions {
  block: (user: AdminUser) => void
  unblock: (user: AdminUser) => void
  reset: (user: AdminUser) => void
  quota: (user: AdminUser) => void
}

/** The items of a row's "…": the same actions as the user's page. */
export function userMenuItems(user: AdminUser, act: UserMenuActions): RowMenuItem[] {
  return [
    user.blocked
      ? { key: 'unblock', label: TEXT.unblock, onSelect: () => act.unblock(user) }
      : { key: 'block', label: TEXT.block, onSelect: () => act.block(user) },
    { key: 'reset', label: TEXT.reset, onSelect: () => act.reset(user) },
    { key: 'quota', label: TEXT.quota, onSelect: () => act.quota(user) },
    {
      key: 'github',
      label: TEXT.github,
      href: githubHref(user.login),
      external: true,
    },
  ]
}

function columns(now: Date, act: UserMenuActions, timeZone?: string): DenseColumn<AdminUser>[] {
  return [
    {
      key: 'login',
      header: 'User',
      width: 'minmax(0, 1.6fr)',
      firstSort: 'ascending',
      cell: (user) => (
        <span className={usersStyles.user}>
          <Avatar login={user.login} src={user.avatarUrl ?? undefined} size={32} />
          <Link to={userHref(user.login)} className={usersStyles.login} title={user.login}>
            {user.login}
          </Link>
        </span>
      ),
    },
    {
      key: 'signedUp',
      header: 'Signed up',
      width: '110px',
      firstSort: 'descending',
      cell: (user) => signedUpDate(user.signedUpAt, timeZone),
    },
    {
      key: 'lastSeen',
      header: 'Last seen',
      width: '110px',
      firstSort: 'descending',
      cell: (user) => lastSeenLabel(user.lastSeenAt, now),
    },
    {
      key: 'today',
      header: 'Today',
      width: '72px',
      align: 'end',
      firstSort: 'descending',
      cell: (user) =>
        atLimit(user) ? <strong>{user.today}</strong> : user.today.toLocaleString('en-US'),
    },
    {
      key: 'total',
      header: 'Total',
      width: '72px',
      align: 'end',
      firstSort: 'descending',
      cell: (user) => user.total.toLocaleString('en-US'),
    },
    {
      key: 'cpu',
      header: 'CPU',
      width: '100px',
      align: 'end',
      firstSort: 'descending',
      cell: (user) => cpuLabel(user.cpuMs),
    },
    {
      key: 'quota',
      header: 'Quota',
      width: '120px',
      firstSort: 'descending',
      cell: (user) => (
        <span className={user.customQuota === null ? undefined : usersStyles.custom}>
          {quotaLabel(user)}
        </span>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      width: '100px',
      firstSort: 'descending',
      cell: (user) => <Badge kind="user" status={user.blocked ? 'blocked' : 'active'} />,
    },
    {
      key: 'actions',
      header: '',
      width: '48px',
      align: 'end',
      cell: (user) => <RowMenu label={TEXT.actions(user.login)} items={userMenuItems(user, act)} />,
    },
  ]
}

interface UsersPageProps {
  // Fixed by tests.
  now?: Date
  timeZone?: string
}

/** Everyone who signed in, what they used, and the actions on them. */
export function UsersPage({ now = new Date(), timeZone }: UsersPageProps) {
  usePageTitle(pageTitle(TEXT.tab))
  const heading = usePageFocus<HTMLHeadingElement>()
  const navigate = useNavigate()
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState<UserStatusFilter>('all')
  const [sort, setSort] = useState<SortState<UserSort>>({
    column: 'today',
    direction: 'descending',
  })
  const settledSearch = useDebounced(search, SEARCH_DELAY)
  const [page, setPage] = useSearchPage(settledSearch)
  const list = useQuery(
    usersQuery({
      search: settledSearch,
      status,
      sort: sort.column,
      descending: sort.direction === 'descending',
      page,
    }),
  )
  const action = useUserAction()
  const blocking = useBlockDialog()
  // The "…" of the row acted on: once the list is read again, a row that left it (blocked under
  // "Active") takes the focus away with it, and the page's heading gets it back.
  const actedOn = useRef<Element | null>(null)
  const remember = () => {
    actedOn.current = document.activeElement
  }
  // Pressed twice while the first answer comes: once is enough.
  const mutate = (user: AdminUser, kind: 'unblock' | 'resetUsage') => {
    if (!action.isPending) {
      remember()
      action.mutate({ user, action: { kind } })
    }
  }
  const act: UserMenuActions = {
    block: (user) => {
      remember()
      blocking.ask(user)
    },
    unblock: (user) => mutate(user, 'unblock'),
    reset: (user) => mutate(user, 'resetUsage'),
    quota: (user) => navigate(`${userHref(user.login)}#quota`),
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
  const shown = pageOf(data?.total ?? 0, (data?.page ?? 1) - 1, data?.pageSize ?? 1)
  const tableStatus = list.isError ? 'error' : data ? 'ready' : 'loading'
  const tableColumns = columns(now, act, timeZone)
  const empty = usersEmpty(settledSearch, status)
  return (
    <>
      <header className={styles.header}>
        <h1 ref={heading} tabIndex={-1} className={styles.title}>
          {TEXT.title}
        </h1>
        <p className={styles.subtitle}>{TEXT.subtitle}</p>
      </header>
      <div className={styles.toolbar}>
        <TableSearch
          placeholder={TEXT.search}
          value={search}
          // A new search starts at its first page once it settles.
          onChange={setSearch}
        />
        <SegmentedControl
          label={TEXT.status}
          options={STATUS_OPTIONS}
          value={status}
          onChange={(value) => {
            setStatus(value)
            setPage(1)
          }}
          size="sm"
        />
        {data && (
          <p className={usersStyles.summary}>
            {usersSummary(data.total, sort.column)}
            <span className={usersStyles.note}>{TEXT.last90}</span>
          </p>
        )}
      </div>
      <DenseTable
        label={TEXT.table}
        columns={tableColumns}
        rows={data?.users ?? []}
        rowKey={(user) => String(user.githubId)}
        sort={sort}
        onSort={(column) => {
          const first = tableColumns.find((item) => item.key === column)?.firstSort
          setSort((before) => nextSort(before, column as UserSort, first))
          setPage(1)
        }}
        status={tableStatus}
        skeletonRows={8}
        empty={{
          ...empty,
          action: settledSearch.trim() ? (
            <Button size="sm" onClick={() => setSearch('')}>
              {TEXT.clear}
            </Button>
          ) : status !== 'all' ? (
            <Button
              size="sm"
              onClick={() => {
                setStatus('all')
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
          range: rangeLabel(shown, data?.total ?? 0),
          hasPrevious: shown.hasPrevious,
          hasNext: shown.hasNext,
          onPrevious: () => setPage(shown.index),
          onNext: () => setPage(shown.index + 2),
        }}
      />
      {blocking.dialog}
    </>
  )
}
