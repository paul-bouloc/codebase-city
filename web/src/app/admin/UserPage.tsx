import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useId, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router'
import { Avatar } from '../../ui/account/Avatar'
import { Button } from '../../ui/actions/Button'
import { ExternalLink } from '../../ui/actions/ExternalLink'
import { type DenseColumn, DenseTable } from '../../ui/admin/DenseTable'
import { pageOf, rangeLabel } from '../../ui/admin/table-sort'
import { Icon } from '../../ui/brand/Icon'
import { Badge } from '../../ui/display/Badge'
import { EmptyState } from '../../ui/feedback/EmptyState'
import { InlineAlert } from '../../ui/feedback/InlineAlert'
import { Skeleton } from '../../ui/feedback/Skeleton'
import { pageTitle, usePageFocus, usePageTitle } from '../routes/use-page'
import styles from './AdminPage.module.css'
import { analysisHref } from './analyses-api'
import { costLabel } from './analyses-text'
import userStyles from './UserPage.module.css'
import { useBlockDialog, useUserAction } from './use-user-action'
import {
  githubHref,
  type UserAnalysis,
  type UserDetail,
  UserNotFoundError,
  userHistoryQuery,
  userHref,
  userKey,
  userQuery,
} from './users-api'
import {
  blockedLine,
  cpuLabel,
  durationLabel,
  historySummary,
  lastSeenLabel,
  MAX_QUOTA,
  type QuotaDraft,
  quotaChanged,
  quotaDraft,
  signedUpDate,
  startedLabel,
  USER_ACTIONS,
  usageLabel,
  wantedQuota,
} from './users-text'

const TEXT = {
  tab: (login: string) => `${login} · Users · Admin`,
  breadcrumb: 'Breadcrumb',
  users: 'Users',
  subtitle: 'Usage, quota and access for one user',
  identity: (githubId: number, signedUp: string, lastSeen: string) =>
    `GitHub id ${githubId} · signed up ${signedUp} · last seen ${lastSeen}`,
  reasonLabel: 'Reason (only visible here):',
  usage: 'Usage',
  last90: 'Last 90 days',
  today: 'Today',
  total: 'Total',
  cpu: 'CPU',
  quota: 'Daily quota',
  defaultQuota: (quota: number) => `Default (${quota} per day, from Settings)`,
  custom: 'Custom',
  customAmount: 'Analyses per day',
  perDay: `per day · 0 to ${MAX_QUOTA}`,
  saveQuota: 'Save quota',
  saving: 'Saving…',
  cancel: 'Cancel',
  history: 'Analysis history',
  historyTable: 'Analysis history',
  noHistory: 'No analyses in the last 90 days',
  noHistoryText: 'Analyses this user launches show here, newest first.',
  historyFailedTitle: 'The history couldn’t be loaded.',
  failedTitle: 'This user couldn’t be loaded.',
  failedBody: 'Nothing was changed. Check the connection, then try again.',
  tryAgain: 'Try again',
  unknownTitle: (login: string) => `No user named “${login}”`,
  unknownText: 'They may have deleted their account, or the login changed.',
  backToUsers: 'Back to users',
}

interface UserPageProps {
  // Fixed by tests.
  now?: Date
  timeZone?: string
}

/** One user: who they are, what they used, their quota and access, and their analyses. */
export function UserPage({ now = new Date(), timeZone }: UserPageProps) {
  const { login = '' } = useParams()
  usePageTitle(pageTitle(TEXT.tab(login)))
  const heading = usePageFocus<HTMLHeadingElement>()
  const user = useQuery(userQuery(login))
  const navigate = useNavigate()
  const client = useQueryClient()
  const { hash, key } = useLocation()
  const loaded = user.data !== undefined
  // Opened from a row's "Change quota": the quota card takes the focus, after the page's heading
  // took it, whether the user was read already or comes later.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each navigation focuses the heading again, then the card
  useEffect(() => {
    if (loaded && hash === '#quota') {
      document.getElementById('quota')?.focus()
    }
  }, [key, hash, loaded])
  const found = user.data?.user.login
  // Opened by GitHub id, or by a login of another case: the address becomes the login's, which
  // the actions keep up to date.
  useEffect(() => {
    if (found && found !== login && user.data) {
      // Already read: the page does not wait for it again.
      client.setQueryData(userKey(found), user.data)
      navigate(`${userHref(found)}${hash}`, { replace: true })
    }
  }, [found, login, hash, navigate, client, user.data])
  return (
    <>
      <nav aria-label={TEXT.breadcrumb} className={userStyles.breadcrumb}>
        <Link to="/admin/users">{TEXT.users}</Link>
        <span aria-hidden="true">/</span>
        <span aria-current="page" className={userStyles.crumb}>
          {login}
        </span>
      </nav>
      <header className={styles.header}>
        <h1 ref={heading} tabIndex={-1} className={`${styles.title} ${userStyles.name}`}>
          {login}
        </h1>
        <p className={styles.subtitle}>{TEXT.subtitle}</p>
      </header>
      {user.data ? (
        <UserBody detail={user.data} now={now} timeZone={timeZone} />
      ) : user.error instanceof UserNotFoundError ? (
        <EmptyState
          compact
          title={TEXT.unknownTitle(login)}
          action={<Link to="/admin/users">{TEXT.backToUsers}</Link>}
        >
          {TEXT.unknownText}
        </EmptyState>
      ) : user.isError ? (
        <InlineAlert
          tone="error"
          title={TEXT.failedTitle}
          action={
            <Button size="sm" loading={user.isFetching} onClick={() => void user.refetch()}>
              {TEXT.tryAgain}
            </Button>
          }
        >
          {TEXT.failedBody}
        </InlineAlert>
      ) : (
        <div className={userStyles.loading} aria-busy="true">
          <Skeleton width="100%" height="96px" />
          <Skeleton width="100%" height="180px" />
        </div>
      )}
    </>
  )
}

interface UserBodyProps {
  detail: UserDetail
  now: Date
  timeZone?: string
}

function UserBody({ detail, now, timeZone }: UserBodyProps) {
  const usageId = useId()
  const { user, block } = detail
  const action = useUserAction()
  const blocking = useBlockDialog()
  return (
    <>
      {block && (
        <div role="note" className={userStyles.blockNote}>
          <Icon name="alert-circle" size={18} />
          <p>
            {blockedLine(block, timeZone)}{' '}
            {block.reason && (
              <>
                {TEXT.reasonLabel} <q>{block.reason}</q>
              </>
            )}
          </p>
        </div>
      )}
      <section className={userStyles.identity}>
        <Avatar login={user.login} src={user.avatarUrl ?? undefined} size={40} />
        <div className={userStyles.who}>
          <p className={userStyles.whoLine}>
            <span className={userStyles.login}>{user.login}</span>
            <Badge kind="user" status={user.blocked ? 'blocked' : 'active'} />
          </p>
          <p className={userStyles.facts}>
            {TEXT.identity(
              user.githubId,
              signedUpDate(user.signedUpAt, timeZone),
              lastSeenLabel(user.lastSeenAt, now),
            )}
          </p>
          <ExternalLink href={githubHref(user.login)} className={userStyles.github}>
            {USER_ACTIONS.github}
            <Icon name="external" size={14} />
          </ExternalLink>
        </div>
        <div className={userStyles.actions}>
          <Button
            loading={action.isPending && action.variables?.action.kind === 'resetUsage'}
            onClick={() => action.mutate({ user, action: { kind: 'resetUsage' } })}
          >
            {USER_ACTIONS.reset}
          </Button>
          {user.blocked ? (
            <Button
              loading={action.isPending && action.variables?.action.kind === 'unblock'}
              onClick={() => action.mutate({ user, action: { kind: 'unblock' } })}
            >
              {USER_ACTIONS.unblock}
            </Button>
          ) : (
            <Button
              variant="dangerQuiet"
              className={userStyles.block}
              onClick={() => blocking.ask(user)}
            >
              {USER_ACTIONS.block}
            </Button>
          )}
        </div>
      </section>
      <div className={userStyles.cards}>
        <section className={userStyles.card} aria-labelledby={usageId}>
          <h2 id={usageId} className="eyebrow-mono">
            {TEXT.usage}
          </h2>
          <dl className={userStyles.figures}>
            <div>
              <dt>{TEXT.today}</dt>
              <dd>{usageLabel(user)}</dd>
            </div>
            <div>
              <dt>
                {TEXT.total} <span className={userStyles.scope}>· {TEXT.last90}</span>
              </dt>
              <dd>{user.total.toLocaleString('en-US')}</dd>
            </div>
            <div>
              <dt>
                {TEXT.cpu} <span className={userStyles.scope}>· {TEXT.last90}</span>
              </dt>
              <dd>{cpuLabel(user.cpuMs)}</dd>
            </div>
          </dl>
        </section>
        <QuotaCard detail={detail} />
      </div>
      <History login={user.login} now={now} timeZone={timeZone} />
      {blocking.dialog}
    </>
  )
}

/** The quota card: the default of the settings, or a number of the user's own. */
function QuotaCard({ detail }: { detail: UserDetail }) {
  const { user } = detail
  const action = useUserAction()
  const [draft, setDraft] = useState<QuotaDraft>(() => quotaDraft(user.customQuota, user.limit))
  const [error, setError] = useState<string>()
  const fieldId = useId()
  const quotaTitleId = useId()
  const errorId = useId()
  const hintId = useId()
  // A quota saved, here or elsewhere, becomes the card's start.
  useEffect(() => {
    setDraft(quotaDraft(user.customQuota, user.limit))
    setError(undefined)
  }, [user.customQuota, user.limit])
  const edit = (next: QuotaDraft) => {
    setDraft(next)
    setError(undefined)
  }
  const save = () => {
    const wanted = wantedQuota(draft)
    if ('error' in wanted) {
      setError(wanted.error)
      document.getElementById(fieldId)?.focus()
      return
    }
    action.mutate({ user, action: { kind: 'quota', quota: wanted.quota } })
  }
  const changed = quotaChanged(draft, user.customQuota)
  // Its id is the "#quota" a row's "Change quota" links to.
  return (
    <section id="quota" tabIndex={-1} className={userStyles.card} aria-labelledby={quotaTitleId}>
      <h2 id={quotaTitleId} className="eyebrow-mono">
        {TEXT.quota}
      </h2>
      <fieldset className={userStyles.choices}>
        <legend className="visually-hidden">{TEXT.quota}</legend>
        <label className={userStyles.choice}>
          <input
            type="radio"
            name="quota"
            checked={draft.mode === 'default'}
            onChange={() => edit({ ...draft, mode: 'default' })}
          />
          {TEXT.defaultQuota(detail.defaultQuota)}
        </label>
        <div className={userStyles.choice}>
          <label className={userStyles.choice}>
            <input
              type="radio"
              name="quota"
              checked={draft.mode === 'custom'}
              onChange={() => edit({ ...draft, mode: 'custom' })}
            />
            {TEXT.custom}
          </label>
          <input
            id={fieldId}
            className={userStyles.amount}
            inputMode="numeric"
            aria-label={TEXT.customAmount}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${errorId} ${hintId}` : hintId}
            value={draft.typed}
            onChange={(event) => edit({ mode: 'custom', typed: event.target.value })}
          />
          <span id={hintId} className={userStyles.scope}>
            {TEXT.perDay}
          </span>
        </div>
        {error && (
          <p id={errorId} role="alert" className={userStyles.error}>
            {error}
          </p>
        )}
      </fieldset>
      <div className={userStyles.cardActions}>
        <Button
          variant="primary"
          blocked={!changed}
          loading={action.isPending}
          loadingLabel={TEXT.saving}
          onClick={save}
        >
          {TEXT.saveQuota}
        </Button>
        <Button
          blocked={!changed || action.isPending}
          onClick={() => edit(quotaDraft(user.customQuota, user.limit))}
        >
          {TEXT.cancel}
        </Button>
      </div>
    </section>
  )
}

function historyColumns(now: Date, timeZone?: string): DenseColumn<UserAnalysis>[] {
  return [
    {
      key: 'repo',
      header: 'Repository',
      width: 'minmax(0, 1fr)',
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
      width: '90px',
      cell: (analysis) => <span className={styles.mono}>{analysis.sha.slice(0, 7)}</span>,
    },
    {
      key: 'started',
      header: 'Started',
      width: '150px',
      cell: (analysis) => (
        <time dateTime={analysis.queuedAt.toISOString()}>
          {startedLabel(analysis.queuedAt, now, timeZone)}
        </time>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      width: '110px',
      cell: (analysis) => <Badge kind="status" status={analysis.state} />,
    },
    {
      key: 'duration',
      header: 'Duration',
      width: '80px',
      align: 'end',
      cell: (analysis) => durationLabel(analysis.durationMs),
    },
    {
      key: 'cost',
      header: 'Cost',
      width: '80px',
      align: 'end',
      cell: costLabel,
    },
  ]
}

function History({ login, now, timeZone }: { login: string; now: Date; timeZone?: string }) {
  const historyId = useId()
  const [page, setPage] = useState(1)
  const history = useQuery(userHistoryQuery(login, page))
  const data = history.data
  const shown = pageOf(data?.total ?? 0, (data?.page ?? 1) - 1, data?.pageSize ?? 1)
  return (
    <section className={userStyles.history} aria-labelledby={historyId}>
      <div className={userStyles.historyHead}>
        <h2 id={historyId} className={userStyles.historyTitle}>
          {TEXT.history}
        </h2>
        {data && <p className={styles.subtitle}>{historySummary(data.total)}</p>}
      </div>
      <DenseTable
        label={TEXT.historyTable}
        columns={historyColumns(now, timeZone)}
        rows={data?.analyses ?? []}
        rowKey={(analysis) => String(analysis.id)}
        sort={{ column: 'started', direction: 'descending' }}
        status={history.isError ? 'error' : data ? 'ready' : 'loading'}
        empty={{ title: TEXT.noHistory, text: TEXT.noHistoryText }}
        error={{
          title: TEXT.historyFailedTitle,
          text: TEXT.failedBody,
          onRetry: () => void history.refetch(),
          retrying: history.isFetching,
        }}
        footer={{
          range: rangeLabel(shown, data?.total ?? 0),
          hasPrevious: shown.hasPrevious,
          hasNext: shown.hasNext,
          onPrevious: () => setPage(shown.index),
          onNext: () => setPage(shown.index + 2),
        }}
      />
    </section>
  )
}
