import type { Language } from '../../data/file-kinds'
import type { CostEstimate } from '../repo/repo-request'

const exact = new Intl.NumberFormat('en-US')
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })

/** "1 star", "842 stars", "69.8k stars", as GitHub rounds them. */
export function starCount(stars: number): string {
  const count = stars < 1000 ? exact.format(stars) : compact.format(stars).toLowerCase()
  return `${count} ${stars === 1 ? 'star' : 'stars'}`
}

const relative = new Intl.RelativeTimeFormat('en-US', { numeric: 'always' })

/** "40 seconds ago", "3 minutes ago", "2 hours ago": how long ago someone started a build. */
export function timeAgo(then: Date, now: Date): string {
  const seconds = Math.max(1, Math.round((now.getTime() - then.getTime()) / 1000))
  if (seconds < 60) {
    return relative.format(-seconds, 'second')
  }
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) {
    return relative.format(-minutes, 'minute')
  }
  return relative.format(-Math.round(minutes / 60), 'hour')
}

/**
 * When building resumes, in the browser's time zone: "3:00 PM" today, "Dec 3, 3:00 PM" on
 * another day.
 */
export function backAround(until: Date, now: Date, timeZone?: string): string {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone, dateStyle: 'short' })
  const sameDay = day.format(until) === day.format(now)
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
    ...(sameDay ? {} : { month: 'short', day: 'numeric' }),
  }).format(until)
}

/**
 * What maintenance says of its end: the time it should end, once still to come; existing cities
 * stay open either way.
 */
export function maintenanceBody(until: Date | null, now: Date, timeZone?: string): string {
  const back =
    until && until.getTime() > now.getTime()
      ? `We expect to be back around ${backAround(until, now, timeZone)}.`
      : 'We’ll be back shortly.'
  return `${back} Existing cities are still open.`
}

/**
 * Where the user's other build stands. The server tells only a coarse stage: no stage yet means
 * it waits in the queue.
 */
export function otherBuildAt(repo: string, stage: string | null): string {
  return stage === null ? `${repo} is in line` : `${repo} is being built`
}

// GitHub's names of the languages the city colours; any other is drawn in the neutral colour.
const LANGUAGES: Record<string, Language> = {
  TypeScript: 'typescript',
  JavaScript: 'javascript',
  Python: 'python',
  Go: 'go',
  CSS: 'css',
}

/** The colour of a repository's language, as GitHub names it. */
export function languageColour(name: string): Language {
  return LANGUAGES[name] ?? 'other'
}

/**
 * What building will cost, said only as far as it is known: a figure from the last measure of the
 * repository, or none before any. Never fewer than it will really take.
 */
export function costText(
  estimate: CostEstimate | null,
  left: number | null,
): { title: string; note?: string } {
  if (!estimate) {
    return {
      title: 'The cost depends on the repository’s size.',
      note: 'You’ll see it once it’s downloaded.',
    }
  }
  const { units, about } = estimate
  const amount = `${exact.format(units)} ${units === 1 ? 'analysis' : 'analyses'}`
  const title = `Building this city uses ${about ? 'about ' : ''}${amount}.`
  // Never more than is left: the quota falls to 0, not below.
  if (left !== null && left > 0 && units > left) {
    return { title, note: `It will use the ${exact.format(left)} you have left today.` }
  }
  return about
    ? { title, note: 'Measured at its last analysis: new commits may change it.' }
    : { title }
}
