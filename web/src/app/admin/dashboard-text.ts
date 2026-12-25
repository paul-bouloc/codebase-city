import type { StatBreakdownItem } from '../../ui/admin/StatTile'
import { exactCount, percent } from '../../ui/display/count-format'
import { byteSize } from './analysis-detail-text'
import {
  type Dashboard,
  type DashboardDay,
  FAILURE_FAMILIES,
  type FailureFamily,
  type Failures,
} from './dashboard-api'
import { blockDate, cpuLabel } from './users-text'

const MINUTE = 60_000

/** "4:12 PM", in the browser's time zone. */
export function timeLabel(date: Date, timeZone?: string): string {
  return new Intl.DateTimeFormat('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    timeZone,
  }).format(date)
}

/** "3:58 PM" today, "Dec 24, 11:40 PM" before. */
function sinceLabel(date: Date, now: Date, timeZone?: string): string {
  const dayOf = new Intl.DateTimeFormat('en-CA', { timeZone, dateStyle: 'short' })
  return dayOf.format(date) === dayOf.format(now)
    ? timeLabel(date, timeZone)
    : blockDate(date, timeZone)
}

function utcDay(day: string, options: Intl.DateTimeFormatOptions): string {
  const date = new Date(`${day}T00:00:00Z`)
  return new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'UTC' }).format(date)
}

/** "Oct 26": a day of the site, which is UTC whatever the browser's zone. */
export function dayLabel(day: string): string {
  return utcDay(day, { month: 'short', day: 'numeric' })
}

/** "Today · Tue, Oct 29". */
export function todayHeading(day: string): string {
  return `Today · ${utcDay(day, { weekday: 'short', month: 'short', day: 'numeric' })}`
}

function plural(count: number, one: string, many: string): string {
  return `${exactCount(count)} ${count === 1 ? one : many}`
}

export function failuresTotal(failures: Failures): number {
  return FAILURE_FAMILIES.reduce((total, family) => total + failures[family], 0)
}

// --- Alerts ---

export type AlertKey = 'waiting' | 'silent' | 'failing' | 'limit'

export interface DashboardAlert {
  key: AlertKey
  tone: 'warning' | 'error'
  fact: string
  detail: string
}

const FAMILY_NAMES: Record<FailureFamily, string> = {
  tooLarge: 'too large',
  timeout: 'timeout',
  github: 'GitHub',
  internal: 'internal',
}

/** The kind with the most failures, and how many: "3 of them “too large”". */
function mostly(failures: Failures): string {
  const total = failuresTotal(failures)
  const first = FAILURE_FAMILIES.reduce((most, family) =>
    failures[family] > failures[most] ? family : most,
  )
  const share = failures[first] === total ? 'all' : exactCount(failures[first])
  return `${share} of them “${FAMILY_NAMES[first]}”`
}

function forMinutes(ms: number): string {
  const minutes = Math.floor(ms / MINUTE)
  return minutes < 120 ? plural(minutes, 'minute', 'minutes') : `${Math.floor(minutes / 60)} hours`
}

/** What needs a hand, the most serious first. */
export function alertsOf(page: Dashboard, timeZone?: string): DashboardAlert[] {
  const { stuck, failing, limitReachedAt } = page.alerts
  const alerts: DashboardAlert[] = []
  if (stuck) {
    const since = sinceLabel(stuck.since, page.at, timeZone)
    alerts.push(
      stuck.by === 'waiting'
        ? {
            key: 'waiting',
            tone: 'error',
            fact: `Queue stuck for ${forMinutes(stuck.forMs)}.`,
            detail: `${stuck.repo} has been waiting since ${since}.`,
          }
        : {
            key: 'silent',
            tone: 'error',
            fact: `A build stopped answering ${forMinutes(stuck.forMs)} ago.`,
            detail: `${stuck.repo} has given no sign of life since ${since}.`,
          },
    )
  }
  if (failing) {
    const failed = failuresTotal(failing.failures)
    alerts.push({
      key: 'failing',
      tone: 'error',
      fact: 'Failure rate above 10%.',
      detail: `${exactCount(failed)} of the last ${exactCount(failing.of)} analyses failed, ${mostly(failing.failures)}.`,
    })
  }
  if (limitReachedAt) {
    const { queued } = page.line
    const left =
      queued > 0 ? `; ${exactCount(queued)} ${queued === 1 ? 'is' : 'are'} still queued` : ''
    alerts.push({
      key: 'limit',
      tone: 'warning',
      fact: `Daily limit reached at ${timeLabel(limitReachedAt, timeZone)}.`,
      detail: `New builds are refused until ${timeLabel(page.resetsAt, timeZone)}${left}.`,
    })
  }
  return alerts
}

/** What to say of the alerts that a refresh brought: those that were not there before. */
export function newAlerts(
  before: readonly DashboardAlert[] | null,
  now: readonly DashboardAlert[],
): string {
  if (!before) {
    return ''
  }
  return now
    .filter((alert) => !before.some((old) => old.key === alert.key))
    .map((alert) => `${alert.fact} ${alert.detail}`)
    .join(' ')
}

// --- Today ---

/** "57 left · 131 launched · resets at 1:00 AM". */
export function limitContext(
  page: Pick<Dashboard, 'today' | 'siteLimit' | 'resetsAt'>,
  timeZone?: string,
): string {
  const left = Math.max(0, page.siteLimit - page.today.units)
  return [
    `${exactCount(left)} left`,
    `${exactCount(page.today.launched)} launched`,
    `resets at ${timeLabel(page.resetsAt, timeZone)}`,
  ].join(' · ')
}

/** "4 queued · oldest waits 2 min". */
export function lineContext(line: Dashboard['line']): string {
  if (line.queued === 0) {
    return 'nobody waits'
  }
  const queued = `${exactCount(line.queued)} queued`
  return line.oldestMs === null ? queued : `${queued} · oldest waits ${cpuLabel(line.oldestMs)}`
}

/** "4% of 143 ended": cancelled ones and those under way are in neither. */
export function failedContext(today: Pick<DashboardDay, 'failures' | 'ended'>): string {
  if (today.ended === 0) {
    return 'none ended yet'
  }
  return `${percent(failuresTotal(today.failures) / today.ended)} of ${exactCount(today.ended)} ended`
}

/** The kinds that happened, in a fixed order. */
export function failureBreakdown(failures: Failures): StatBreakdownItem[] {
  return FAILURE_FAMILIES.filter((family) => failures[family] > 0).map((family) => ({
    label: FAMILY_NAMES[family],
    count: exactCount(failures[family]),
  }))
}

export function signUpsContext(signedUp: number): string {
  return signedUp === 0 ? 'no new sign-up' : plural(signedUp, 'new sign-up', 'new sign-ups')
}

// --- Charts ---

export interface Series {
  title: string
  current: string
  points: { label: string; value: number; text: string }[]
  summary: string
}

function series(
  title: string,
  days: readonly DashboardDay[],
  value: (day: DashboardDay) => number,
  now: (day: DashboardDay) => string,
  text: (day: DashboardDay) => string,
): Series {
  const today = days.at(-1)
  const current = today ? now(today) : '0'
  return {
    title,
    current: `today ${current}`,
    points: days.map((day) => ({ label: dayLabel(day.day), value: value(day), text: text(day) })),
    summary: `${title}, last ${days.length} days. Today ${current}.`,
  }
}

export function analysesSeries(days: readonly DashboardDay[]): Series {
  return series(
    'Analyses per day',
    days,
    (day) => day.units,
    (day) => exactCount(day.units),
    (day) => `${plural(day.units, 'analysis', 'analyses')} · ${exactCount(day.launched)} launched`,
  )
}

export function cpuSeries(days: readonly DashboardDay[]): Series {
  return series(
    'CPU minutes per day',
    days,
    (day) => day.cpuMs / MINUTE,
    (day) => cpuLabel(day.cpuMs),
    (day) => cpuLabel(day.cpuMs),
  )
}

export function failuresSeries(days: readonly DashboardDay[]): Series {
  return series(
    'Failures per day',
    days,
    (day) => failuresTotal(day.failures),
    (day) => exactCount(failuresTotal(day.failures)),
    (day) => plural(failuresTotal(day.failures), 'failure', 'failures'),
  )
}

/** The days named under a chart: one a week from the first, then today. */
export function weekTicks(days: readonly DashboardDay[]): { index: number; label: string }[] {
  const last = days.length - 1
  return days.flatMap((day, index) => {
    if (index === last) {
      return [{ index, label: 'Today' }]
    }
    // Too close to today, a date would run into it.
    return index % 7 === 0 && last - index >= 5 ? [{ index, label: dayLabel(day.day) }] : []
  })
}

// Fewer failures in a day are nothing to point at.
const WORST_FROM = 5

/** "Oct 18: 21 failures, 12 of them “GitHub”.": the worst day, the latest of equals. */
export function worstDay(days: readonly DashboardDay[]): string | null {
  let worst: DashboardDay | null = null
  for (const day of days) {
    if (!worst || failuresTotal(day.failures) >= failuresTotal(worst.failures)) {
      worst = day
    }
  }
  if (!worst || failuresTotal(worst.failures) < WORST_FROM) {
    return null
  }
  const failed = plural(failuresTotal(worst.failures), 'failure', 'failures')
  return `${dayLabel(worst.day)}: ${failed}, ${mostly(worst.failures)}.`
}

// --- Storage ---

/** "2,410 cities · 740 KB average". */
export function citiesStored(storage: Dashboard['storage']): string {
  if (storage.cities === 0) {
    return 'No cities stored yet'
  }
  const cities = plural(storage.cities, 'city', 'cities')
  return storage.averageBytes === null
    ? cities
    : `${cities} · ${byteSize(storage.averageBytes)} average`
}

/** "36% of the 5 GB volume". */
export function volumeUsed(databaseBytes: number, volumeBytes: number): string {
  return `${percent(databaseBytes / volumeBytes)} of the ${byteSize(volumeBytes)} volume`
}
