import type { SelectOption } from '../../ui/admin/FloatingSelect'
import type { AnalysisStatus } from '../../ui/display/Badge'
import { exactCount } from '../../ui/display/count-format'
import { sizeLimit } from '../progress/progress-text'
import type { AdminAnalysis, AnalysisActed, AnalysisAction, AnalysisPeriod } from './analyses-api'

export const STATE_LABELS: Record<AnalysisStatus, string> = {
  queued: 'Queued',
  building: 'Building',
  done: 'Done',
  failed: 'Failed',
  cancelled: 'Cancelled',
}

const PERIODS: Record<AnalysisPeriod, { option: string; scope: string }> = {
  today: { option: 'Today', scope: 'today' },
  '7d': { option: 'Last 7 days', scope: 'in the last 7 days' },
  '30d': { option: 'Last 30 days', scope: 'in the last 30 days' },
  all: { option: 'All time', scope: '' },
}

export const PERIOD_OPTIONS: readonly SelectOption<AnalysisPeriod>[] = (
  ['today', '7d', '30d', 'all'] as const
).map((period) => ({ value: period, label: PERIODS[period].option }))

/** "today", "in the last 7 days": after the count of the footer. Nothing for all time. */
export function periodScope(period: AnalysisPeriod): string {
  return PERIODS[period].scope
}

/** "3:58 PM" for today, "Oct 27" before, in the browser's time zone. */
export function startedLabel(date: Date, now: Date, timeZone?: string): string {
  const dayOf = new Intl.DateTimeFormat('en-CA', { timeZone, dateStyle: 'short' })
  if (dayOf.format(date) === dayOf.format(now)) {
    return new Intl.DateTimeFormat('en-US', {
      hour: 'numeric',
      minute: '2-digit',
      timeZone,
    }).format(date)
  }
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone }).format(date)
}

function over(cause: string, limit: number | null, cited: (limit: number) => string): string {
  return limit === null ? cause : `${cause} · over ${cited(limit)}`
}

/**
 * Why an analysis did not end with a city, in a few words: its failure with the limit it went
 * over, or who cancelled it. Nothing for any other state. A failure code this version does not
 * know reads as internal.
 */
export function failureLabel(
  analysis: Pick<AdminAnalysis, 'state' | 'failure' | 'limit' | 'cancelledBy'>,
): string {
  if (analysis.state === 'cancelled') {
    switch (analysis.cancelledBy) {
      case 'launcher':
        return 'Cancelled by user'
      case 'admin':
        return 'Cancelled by an administrator'
      default:
        return 'Cancelled'
    }
  }
  if (analysis.state !== 'failed') {
    return ''
  }
  const { limit } = analysis
  switch (analysis.failure) {
    case 'archive_too_large':
      return over('Archive too large', limit, sizeLimit)
    case 'unpacked_too_large':
      return over('Unpacked too large', limit, sizeLimit)
    case 'kept_too_large':
      return over('Too much code kept', limit, sizeLimit)
    case 'too_many_files':
      return over('Too many files', limit, exactCount)
    case 'too_many_entries':
      return over('Too many archive entries', limit, exactCount)
    case 'download_timeout':
      return 'Download timeout'
    case 'analysis_timeout':
      return 'Analysis timeout'
    case 'github_unavailable':
      return 'GitHub unavailable'
    case 'not_found':
      return 'Repository not found'
    case 'empty':
      return 'Empty repository'
    case 'invalid_archive':
      return 'Invalid archive'
    case 'result_too_large':
      return 'City too large to store'
    case 'interrupted':
      return 'Interrupted'
    default:
      return 'Internal'
  }
}

/** What an analysis took from its launcher: its units, "refunded", or "free" for an admin's retry. */
export function costLabel(analysis: Pick<AdminAnalysis, 'state' | 'cost' | 'charged'>): string {
  if (analysis.state === 'failed' || analysis.state === 'cancelled') {
    return 'refunded'
  }
  return analysis.charged ? String(analysis.cost) : 'free'
}

/** The title of a free cost: what an admin's retry counts, and for whom. */
export function freeCostTitle(cost: number): string {
  const units = cost === 1 ? '1 analysis' : `${cost} analyses`
  return `Retried by an administrator: ${units} for the site’s cap, nothing for its launcher.`
}

/** Which actions a row offers: Cancel while it waits or builds, Retry once after a failure. */
export function rowAction(
  analysis: Pick<AdminAnalysis, 'state' | 'retriedAs'>,
): AnalysisAction | null {
  if (analysis.state === 'queued' || analysis.state === 'building') {
    return 'cancel'
  }
  return analysis.state === 'failed' && analysis.retriedAs === null ? 'retry' : null
}

export const ACTION_LABELS: Record<AnalysisAction, string> = { cancel: 'Cancel', retry: 'Retry' }

export interface AnalysesFilters {
  states: readonly AnalysisStatus[]
  period: AnalysisPeriod
  user: string
  repo: string
}

/** Why the table is empty: no status chosen, filters too narrow, or no analysis yet. */
export function analysesEmpty(filters: AnalysesFilters): { title: string; text: string } {
  if (filters.states.length === 0) {
    return { title: 'No status selected', text: 'Turn on at least one status to see analyses.' }
  }
  const narrowed =
    filters.states.length < 5 || filters.user.trim() !== '' || filters.repo.trim() !== ''
  if (narrowed) {
    return {
      title: 'No analysis matches these filters.',
      text: 'Turn on more statuses, widen the period or clear the searches.',
    }
  }
  if (filters.period !== 'all') {
    return {
      title: `No analyses ${periodScope(filters.period)}`,
      text: 'Pick a longer period to see older ones.',
    }
  }
  return { title: 'No analyses yet', text: 'Analyses show here as people build cities.' }
}

const STAGES: Record<string, string> = {
  downloading: 'Downloading',
  analyzing: 'Analyzing',
  storing: 'Building the city',
}

/** "2 min in", "less than a minute in": how long a build has run. */
function runningFor(startedAt: Date | null, now: Date): string {
  const minutes = startedAt ? Math.floor((now.getTime() - startedAt.getTime()) / 60_000) : 0
  return minutes < 1 ? 'less than a minute in' : `${minutes} min in`
}

/** The cancel dialog's text: where the analysis stands, then what cancelling does. */
export function cancelText(
  analysis: Pick<AdminAnalysis, 'repo' | 'launcher' | 'state' | 'stage' | 'startedAt'>,
  now: Date,
): string {
  const by = analysis.launcher ? ` started by ${analysis.launcher}` : ''
  const where =
    analysis.state === 'building'
      ? `is at ${STAGES[analysis.stage ?? ''] ?? 'work'}, ${runningFor(analysis.startedAt, now)}. It stops now`
      : 'is waiting in line. It leaves the line now'
  const refund = analysis.launcher
    ? '; the user gets the analysis back and sees “cancelled by an administrator”.'
    : '.'
  return `${analysis.repo}${by} ${where} and is marked Cancelled${refund}`
}

const LOGGED = 'Logged in the audit log.'

/** The toast once an action is done: what changed, then its effect. */
export function actedToast(
  analysis: Pick<AdminAnalysis, 'repo' | 'launcher'>,
  acted: AnalysisActed,
): { title: string; body: string } {
  const { repo, launcher } = analysis
  switch (acted.outcome) {
    case 'cancelled':
      return {
        title: 'Analysis cancelled',
        body: launcher ? `${launcher} got the analysis back. ${LOGGED}` : LOGGED,
      }
    case 'queued':
      return {
        title: `Retry queued for ${repo}`,
        body: launcher
          ? `Started as ${launcher}, at no cost to ${launcher}.`
          : 'Started at no cost to anyone.',
      }
    case 'joined':
      return {
        title: `Retry joined the build of ${repo}`,
        body: `This commit was already being built. ${LOGGED}`,
      }
    case 'stored':
      return {
        title: `${repo} is already built`,
        body: 'This commit has its city by now: nothing was queued.',
      }
  }
}

/** The toast when the analysis had moved on before the action: nothing was done. */
export function movedOnToast(action: AnalysisAction): { title: string; body: string } {
  return action === 'cancel'
    ? { title: 'Nothing to cancel', body: 'This analysis ended meanwhile. Nothing was changed.' }
    : { title: 'Nothing to retry', body: 'This analysis was retried already. Nothing was changed.' }
}

/** The toast when an action failed outside a dialog. */
export const ACTION_FAILED = {
  title: 'The change couldn’t be saved.',
  body: 'Nothing was changed. Try again in a moment.',
}
