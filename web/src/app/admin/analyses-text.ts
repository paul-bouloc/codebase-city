import type { SelectOption } from '../../ui/admin/FloatingSelect'
import { type Page, rangeLabel } from '../../ui/admin/table-sort'
import type { AnalysisStatus } from '../../ui/display/Badge'
import { exactCount } from '../../ui/display/count-format'
import { sizeLimit } from '../progress/progress-text'
import {
  type AdminAnalysis,
  ANALYSIS_STATES,
  type AnalysesFilter,
  type AnalysisActed,
  type AnalysisAction,
  AnalysisGoneError,
  AnalysisMovedOnError,
  type AnalysisPeriod,
  LauncherBlockedError,
} from './analyses-api'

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

/**
 * What an analysis took from its launcher: its units, "refunded" once failed or cancelled, or
 * "free" for an admin's retry, which never took anything.
 */
export function costLabel(analysis: {
  state: AnalysisStatus
  cost: number
  charged: boolean
}): string {
  if (!analysis.charged) {
    return 'free'
  }
  return analysis.state === 'failed' || analysis.state === 'cancelled'
    ? 'refunded'
    : String(analysis.cost)
}

/** What a free cost means: what an admin's retry counts, and for whom. */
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

export type AnalysesFilters = Omit<AnalysesFilter, 'page'>

/** Whether the filters leave some analyses of the period out: statuses or searches. */
export function narrowed(filters: AnalysesFilters): boolean {
  return (
    filters.states.length < ANALYSIS_STATES.length ||
    filters.user.trim() !== '' ||
    filters.repo.trim() !== ''
  )
}

/** Only the failures: the table is named for them, as the design draws it. */
export function failuresOnly(filters: Pick<AnalysesFilters, 'states'>): boolean {
  return filters.states.length === 1 && filters.states[0] === 'failed'
}

/**
 * The footer: "1–25 of 143 today", or for the failures alone "4 failures in the last 7 days", with
 * the range once there is more than a page.
 */
export function analysesRange(
  page: Page,
  total: number,
  filters: Pick<AnalysesFilters, 'states' | 'period'>,
): string {
  const scope = periodScope(filters.period)
  if (!failuresOnly(filters)) {
    return rangeLabel(page, total, scope)
  }
  const failures = total === 1 ? 'failure' : 'failures'
  if (page.hasPrevious || page.hasNext) {
    return rangeLabel(page, total, [failures, scope].filter(Boolean).join(' '))
  }
  return [`${exactCount(total)} ${failures}`, scope].filter(Boolean).join(' ')
}

/** Why the table is empty: no status chosen, filters too narrow, or no analysis yet. */
export function analysesEmpty(filters: AnalysesFilters): { title: string; text: string } {
  if (filters.states.length === 0) {
    return { title: 'No status selected', text: 'Turn on at least one status to see analyses.' }
  }
  if (narrowed(filters)) {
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
  analysis: Pick<AdminAnalysis, 'repo' | 'launcher' | 'state' | 'stage' | 'startedAt' | 'charged'>,
  now: Date,
): string {
  const by = analysis.launcher ? ` started by ${analysis.launcher}` : ''
  const where =
    analysis.state === 'building'
      ? `is at ${STAGES[analysis.stage ?? ''] ?? 'work'}, ${runningFor(analysis.startedAt, now)}. It stops now`
      : 'is waiting in line. It leaves the line now'
  // An admin's retry took nothing from its launcher: nothing to give back.
  const refund = !analysis.launcher
    ? '.'
    : analysis.charged
      ? '; the user gets the analysis back and sees “cancelled by an administrator”.'
      : '; the user sees “cancelled by an administrator”.'
  return `${analysis.repo}${by} ${where} and is marked Cancelled${refund}`
}

const LOGGED = 'Logged in the audit log.'

export interface ActionToast {
  tone: 'success' | 'info' | 'error'
  title: string
  body: string
}

/** The toast once an action is done: what changed, then its effect. Nothing done reads neutral. */
export function actedToast(
  analysis: Pick<AdminAnalysis, 'repo' | 'launcher' | 'charged'>,
  acted: AnalysisActed,
): ActionToast {
  const { repo, launcher } = analysis
  switch (acted.outcome) {
    case 'cancelled':
      return {
        tone: 'success',
        title: 'Analysis cancelled',
        body: launcher && analysis.charged ? `${launcher} got the analysis back.` : LOGGED,
      }
    case 'queued':
      return {
        tone: 'success',
        title: `Retry queued for ${repo}`,
        body: launcher
          ? `Started as ${launcher}, at no cost to ${launcher}.`
          : 'Started at no cost to anyone.',
      }
    case 'joined':
      return {
        tone: 'success',
        title: `Retry joined the build of ${repo}`,
        body: 'This commit was already being built.',
      }
    case 'stored':
      return {
        tone: 'info',
        title: `${repo} is already built`,
        body: 'This commit has its city by now: nothing was queued.',
      }
  }
}

/** The analysis ended before it could be cancelled. */
export const NOTHING_TO_CANCEL: ActionToast = {
  tone: 'info',
  title: 'Nothing to cancel',
  body: 'This analysis ended meanwhile. Nothing was changed.',
}

/** The toast when an action failed outside a dialog. */
export const ACTION_FAILED = {
  title: 'The change couldn’t be saved.',
  body: 'Nothing was changed. Try again in a moment.',
}

/**
 * What a failed action says, and whether it ends the attempt: an analysis that moved on, is gone,
 * or whose launcher is blocked closes the dialog with a neutral toast, nothing to try again. Any
 * other failure keeps the dialog, which says it itself (`quiet`); outside one, an error toast.
 */
export function failedToast(
  error: unknown,
  action: AnalysisAction,
  analysis: Pick<AdminAnalysis, 'launcher'>,
  quiet: boolean,
): { toast: ActionToast | null; ends: boolean } {
  if (error instanceof AnalysisMovedOnError) {
    const toast: ActionToast =
      action === 'cancel'
        ? NOTHING_TO_CANCEL
        : {
            tone: 'info',
            title: 'Nothing to retry',
            body: 'This analysis was retried already. Nothing was changed.',
          }
    return { toast, ends: true }
  }
  if (error instanceof AnalysisGoneError) {
    return {
      toast: {
        tone: 'info',
        title: 'This analysis no longer exists',
        body: 'Its repository was removed. Nothing was changed.',
      },
      ends: true,
    }
  }
  if (error instanceof LauncherBlockedError) {
    const who = analysis.launcher ?? 'Its launcher'
    return {
      toast: {
        tone: 'info',
        title: `${who} is blocked`,
        body: `Unblock ${analysis.launcher ?? 'its launcher'} to retry this analysis. Nothing was changed.`,
      },
      ends: true,
    }
  }
  return { toast: quiet ? null : { tone: 'error', ...ACTION_FAILED }, ends: false }
}
