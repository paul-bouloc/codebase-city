import type {
  AdminUser,
  UserActed,
  UserAction,
  UserAnalysis,
  UserBlock,
  UserSort,
} from './users-api'

const number = new Intl.NumberFormat('en-US')

/** "Apr 17, 2026", in the browser's time zone. */
export function signedUpDate(date: Date, timeZone?: string): string {
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone,
  }).format(date)
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** "now", "12 min ago", "6 h ago", "yesterday", "3 days ago", "2 weeks ago", "5 months ago". */
export function lastSeenLabel(date: Date, now: Date): string {
  const ago = Math.max(0, now.getTime() - date.getTime())
  if (ago < MINUTE) {
    return 'now'
  }
  if (ago < HOUR) {
    return `${Math.floor(ago / MINUTE)} min ago`
  }
  if (ago < DAY) {
    return `${Math.floor(ago / HOUR)} h ago`
  }
  const days = Math.floor(ago / DAY)
  if (days < 2) {
    return 'yesterday'
  }
  if (days < 14) {
    return `${days} days ago`
  }
  if (days < 60) {
    return `${Math.floor(days / 7)} weeks ago`
  }
  if (days < 365) {
    return `${Math.floor(days / 30)} months ago`
  }
  const years = Math.floor(days / 365)
  return years === 1 ? 'a year ago' : `${years} years ago`
}

/** "42 s", "18 min", "1 h 08 min": processor time, never more precise than a second. */
export function cpuLabel(ms: number): string {
  const seconds = Math.floor(ms / 1000)
  if (seconds < 60) {
    return `${seconds} s`
  }
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) {
    return `${minutes} min`
  }
  const hours = Math.floor(minutes / 60)
  return `${number.format(hours)} h ${String(minutes % 60).padStart(2, '0')} min`
}

/** "default (10)" or "custom (25)". */
export function quotaLabel(user: Pick<AdminUser, 'customQuota' | 'limit'>): string {
  return user.customQuota === null ? `default (${user.limit})` : `custom (${user.customQuota})`
}

/** A user who launched their whole quota today: their count is set in bold, not in red. */
export function atLimit(user: Pick<AdminUser, 'today' | 'limit'>): boolean {
  return user.limit > 0 && user.today >= user.limit
}

const SORT_NAMES: Record<UserSort, string> = {
  login: 'login',
  signedUp: 'sign-up date',
  lastSeen: 'last visit',
  today: 'analyses today',
  total: 'analyses in 90 days',
  cpu: 'CPU time',
  quota: 'quota',
  status: 'status',
}

/** "1,284 users · sorted by analyses today". */
export function usersSummary(total: number, sort: UserSort): string {
  const users = total === 1 ? '1 user' : `${number.format(total)} users`
  return `${users} · sorted by ${SORT_NAMES[sort]}`
}

/** Why the table is empty: a search, a status filter, or nobody yet. */
export function usersEmpty(
  search: string,
  status: 'all' | 'active' | 'blocked',
): { title: string; text: string } {
  const typed = search.trim()
  if (typed) {
    return {
      title: `No user matches “${typed}”.`,
      text: 'Search looks at GitHub logins only. Clear the search or check the status filter.',
    }
  }
  if (status === 'blocked') {
    return { title: 'No blocked users', text: 'Nobody is blocked right now.' }
  }
  if (status === 'active') {
    return { title: 'No active users', text: 'Every user is blocked.' }
  }
  return { title: 'No users yet', text: 'People who sign in with GitHub show here.' }
}

/** "Today 10:42 AM", "Yesterday 4:15 PM", or "Oct 28, 10:42 AM", in the browser's time zone. */
export function startedLabel(date: Date, now: Date, timeZone?: string): string {
  const dayOf = new Intl.DateTimeFormat('en-CA', { timeZone, dateStyle: 'short' })
  const time = new Intl.DateTimeFormat('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    timeZone,
  }).format(date)
  const day = dayOf.format(date)
  if (day === dayOf.format(now)) {
    return `Today ${time}`
  }
  if (day === dayOf.format(new Date(now.getTime() - DAY))) {
    return `Yesterday ${time}`
  }
  const short = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone })
  return `${short.format(date)}, ${time}`
}

/** "2:31", minutes and seconds; "—" before it ends. */
export function durationLabel(ms: number | null): string {
  if (ms === null) {
    return '—'
  }
  const seconds = Math.round(ms / 1000)
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

/** What an analysis cost its launcher: its units, or "refunded" once failed or cancelled. */
export function costLabel(analysis: Pick<UserAnalysis, 'state' | 'cost'>): string {
  return analysis.state === 'failed' || analysis.state === 'cancelled'
    ? 'refunded'
    : String(analysis.cost)
}

/** "61 analyses · newest first". */
export function historySummary(total: number): string {
  const analyses = total === 1 ? '1 analysis' : `${number.format(total)} analyses`
  return `${analyses} · newest first`
}

/** "Oct 29, 4:15 PM", in the browser's time zone. */
export function blockDate(date: Date, timeZone?: string): string {
  const day = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone })
  const time = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone })
  return `${day.format(date)}, ${time.format(date)}`
}

/** "Blocked Oct 29, 4:15 PM by theo-marchand." */
export function blockedLine(block: UserBlock, timeZone?: string): string {
  const by = block.by ? ` by ${block.by}` : ''
  return `Blocked ${blockDate(block.at, timeZone)}${by}.`
}

/** The effect of a block, in its dialog: the user named by login, never by a pronoun. */
export function blockEffect(login: string): string {
  return `${login} won’t be able to build or rebuild cities. Their cities stay public and they can still sign in and view everything. Queued analyses are cancelled and refunded.`
}

/** "1 queued analysis was cancelled and refunded.", or what a block changed without any. */
export function blockedToastBody(cancelled: number): string {
  if (cancelled === 0) {
    return 'No analysis was waiting. Logged in the audit log.'
  }
  const analyses = cancelled === 1 ? '1 queued analysis was' : `${cancelled} queued analyses were`
  return `${analyses} cancelled and refunded.`
}

/** "3 of 10": units used today, of the quota. */
export function usageLabel(user: Pick<AdminUser, 'today' | 'limit'>): string {
  return `${number.format(user.today)} of ${number.format(user.limit)}`
}

export const MAX_QUOTA = 200
export const MAX_REASON = 500

/** The quota typed in the field, or why it can't be saved. */
export function parseQuota(typed: string): { quota: number } | { error: string } {
  const trimmed = typed.trim()
  if (!/^\d+$/.test(trimmed) || Number(trimmed) > MAX_QUOTA) {
    return { error: `Enter a whole number from 0 to ${MAX_QUOTA}.` }
  }
  return { quota: Number(trimmed) }
}

const LOGGED = 'Logged in the audit log.'

/** The toast once an action is done: what changed, then its effect. */
export function actedToast(
  action: UserAction,
  before: Pick<AdminUser, 'login' | 'customQuota' | 'limit'>,
  after: UserActed,
): { title: string; body: string } {
  const login = before.login
  if (!after.changed) {
    return { title: 'Nothing changed', body: `${login} was already this way.` }
  }
  switch (action.kind) {
    case 'block':
      return { title: `${login} is blocked`, body: blockedToastBody(after.cancelled) }
    case 'unblock':
      return { title: `${login} is unblocked`, body: `They can build cities again. ${LOGGED}` }
    case 'resetUsage':
      return {
        title: 'Today’s usage reset',
        body: `${login} is back to ${usageLabel(after.user)} today. ${LOGGED}`,
      }
    case 'quota':
      return {
        title: 'Quota saved',
        body: `${login}: ${quotaLabel(before)} → ${quotaLabel(after.user)}, from now. ${LOGGED}`,
      }
  }
}

/** The toast when an action failed outside a dialog. */
export const ACTION_FAILED = {
  title: 'The change couldn’t be saved.',
  body: 'Nothing was changed. Try again in a moment.',
}

/** The quota card's choice: the default of the settings, or a number of the user's own. */
export interface QuotaDraft {
  mode: 'default' | 'custom'
  // The number typed, kept while the default is picked.
  typed: string
}

/** The card as the user's quota is now. */
export function quotaDraft(customQuota: number | null, limit: number): QuotaDraft {
  return customQuota === null
    ? { mode: 'default', typed: String(limit) }
    : { mode: 'custom', typed: String(customQuota) }
}

/** The quota to save from the card, or why it can't be saved. */
export function wantedQuota(draft: QuotaDraft): { quota: number | null } | { error: string } {
  return draft.mode === 'default' ? { quota: null } : parseQuota(draft.typed)
}

/** Whether the card asks for something else than the user has. */
export function quotaChanged(draft: QuotaDraft, customQuota: number | null): boolean {
  const wanted = wantedQuota(draft)
  return !('quota' in wanted) || wanted.quota !== customQuota
}

/** The actions on a user, named the same in a row's "…" and on their page. */
export const USER_ACTIONS = {
  block: 'Block…',
  unblock: 'Unblock',
  reset: 'Reset today’s usage',
  quota: 'Change quota',
  github: 'GitHub profile',
} as const
