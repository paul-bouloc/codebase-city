import type { SelectOption } from '../../ui/admin/FloatingSelect'
import type { AuditBy, AuditDays, AuditLine } from './admin-api'

/** The actions the log can hold, by code, as the admin names them. */
export const ACTION_LABELS: Readonly<Record<string, string>> = {
  old_commit_removed: 'Old commit removed',
  setting_changed: 'Setting changed',
  user_blocked: 'User blocked',
  user_unblocked: 'User unblocked',
  usage_reset: 'Usage reset',
  quota_changed: 'Quota changed',
  analysis_cancelled: 'Analysis cancelled',
  analysis_retried: 'Analysis retried',
  city_featured: 'City featured',
  city_unfeatured: 'City unfeatured',
  featured_order_changed: 'Featured order changed',
  city_hidden: 'City hidden',
  city_shown: 'City shown',
  city_purged: 'City purged',
  city_rebuilt: 'City rebuilt',
}

/** An action's name; an unknown code (a newer server) shows as it is. */
export function actionLabel(code: string): string {
  return ACTION_LABELS[code] ?? code
}

const PERIODS: Record<AuditDays, { option: string; scope: string }> = {
  7: { option: 'Last 7 days', scope: 'in the last 7 days' },
  30: { option: 'Last 30 days', scope: 'in the last 30 days' },
  365: { option: 'Last 12 months', scope: 'in the last 12 months' },
}

export const PERIOD_OPTIONS: readonly SelectOption<'7' | '30' | '365'>[] = (
  [7, 30, 365] as const
).map((days) => ({ value: String(days) as '7' | '30' | '365', label: PERIODS[days].option }))

/** "in the last 7 days", after the count of the footer and in the empty state. */
export function periodScope(days: AuditDays): string {
  return PERIODS[days].scope
}

export const SYSTEM = 'system'

/** Who did it: a login, or "system". */
export function byLabel(line: Pick<AuditLine, 'by'>): string {
  return line.by ?? SYSTEM
}

/** What it was done to: a repository and commit, a setting, or the user it concerns. */
export function targetLabel(line: Pick<AuditLine, 'target' | 'user'>): string {
  return line.target ?? line.user ?? ''
}

/**
 * "Active → Blocked · “Scripted builds of 40 forks…”": the change, then what more there is to
 * say about it, then the admin's note, quoted.
 */
export function changeLabel(line: Pick<AuditLine, 'before' | 'after' | 'detail' | 'note'>): string {
  const change =
    line.before && line.after ? `${line.before} → ${line.after}` : (line.after ?? line.before)
  const note = line.note ? `“${line.note}”` : null
  return [change, line.detail, note].filter(Boolean).join(' · ')
}

/** "Oct 29, 4:15 PM", in the browser's time zone. */
export function auditDate(date: Date, timeZone?: string): string {
  const day = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone }).format(
    date,
  )
  const time = new Intl.DateTimeFormat('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    timeZone,
  }).format(date)
  return `${day}, ${time}`
}

/** The "By" filter's value, as its picker holds it. */
export function byValue(by: AuditBy): string {
  return by.kind === 'login' ? `login:${by.login}` : by.kind
}

export function byFromValue(value: string): AuditBy {
  if (value.startsWith('login:')) {
    return { kind: 'login', login: value.slice('login:'.length) }
  }
  return value === 'system' ? { kind: 'system' } : { kind: 'anyone' }
}

/** Anyone, each login that acted, then the system. The login filtered on stays listed. */
export function byOptions(actors: readonly string[], by: AuditBy): SelectOption<string>[] {
  const logins = by.kind === 'login' && !actors.includes(by.login) ? [...actors, by.login] : actors
  return [
    { value: 'anyone', label: 'Anyone' },
    ...logins.map((login) => ({ value: `login:${login}`, label: login })),
    { value: 'system', label: SYSTEM },
  ]
}

export const ACTION_OPTIONS: readonly SelectOption<string>[] = [
  { value: '', label: 'All actions' },
  ...Object.entries(ACTION_LABELS).map(([value, label]) => ({ value, label })),
]

/** The empty state: why nothing shows, and how to see more. */
export function emptyText(search: string, days: AuditDays): { title: string; text: string } {
  const query = search.trim()
  const scope = periodScope(days)
  const keeps = 'The audit log keeps every admin action and system change for a year.'
  return {
    title: query ? `Nothing logged for “${query}” ${scope}.` : `Nothing logged ${scope}.`,
    text: days === 365 ? keeps : `${keeps} Try a longer period.`,
  }
}
