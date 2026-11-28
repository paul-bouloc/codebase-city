import { exactCount } from '../../ui/display/count-format'
import type { BuildStep } from '../../ui/feedback/analysis-steps'
import type { Photo } from './photo'
import { sizeLimit } from './progress-text'
import type { ProgressView } from './progress-view'

/** What a failed build offers next. */
export type FailureAction = 'try-again' | 'github-status' | 'open-issue'

export interface FailureMessage {
  title: string
  body: string
  // Besides the way home, which every failure has.
  actions: FailureAction[]
}

const REFUNDED = 'Your analysis was refunded.'
// Someone else's build: nothing of theirs was used.
const NOTHING_USED = 'Nothing was used on your side.'

function over(limit: number | null, cited: (limit: number) => string): string {
  return limit === null ? '' : ` (over ${cited(limit)})`
}

/**
 * Why a build failed and what to do, as the design words it. The refund is told to its launcher
 * only; a code this version does not know reads as an error on our side.
 */
export function failureMessage(photo: Photo): FailureMessage {
  const refund = photo.refunded === null ? NOTHING_USED : REFUNDED
  const { limit } = photo
  const final = (title: string, extra = ''): FailureMessage => ({
    title,
    body: `${refund}${extra}`,
    actions: [],
  })
  switch (photo.failure) {
    case 'archive_too_large':
      return final(`This repository is too large for Codebase City${over(limit, sizeLimit)}.`)
    case 'unpacked_too_large':
      return final(`This repository is too large once unpacked${over(limit, sizeLimit)}.`)
    case 'kept_too_large':
      return final(
        `This repository has too much code for Codebase City${over(limit, (bytes) => `${sizeLimit(bytes)} kept`)}.`,
      )
    case 'too_many_files':
      return final(
        `This repository has too many files for Codebase City${over(limit, (count) => `${exactCount(count)} kept files`)}.`,
      )
    case 'too_many_entries':
      return final(
        `This repository’s archive has too many entries for Codebase City${over(limit, exactCount)}.`,
      )
    case 'not_found':
      return final(
        'We couldn’t find this repository any more.',
        ' It may have been deleted or made private.',
      )
    case 'empty':
      return final('This repository is empty.', ' Its default branch has no files to build.')
    case 'download_timeout':
      return {
        title: 'Downloading the code took too long and was stopped.',
        body: `${refund} Trying again later often works.`,
        actions: ['try-again'],
      }
    case 'analysis_timeout':
      return {
        title: 'The analysis took too long and was stopped.',
        body: refund,
        actions: ['try-again'],
      }
    case 'github_unavailable':
      return {
        title: 'GitHub didn’t answer while we were downloading the code.',
        body: `${refund} GitHub may be having a moment; trying again in a few minutes usually works.`,
        actions: ['try-again', 'github-status'],
      }
    default:
      return {
        title: 'Something went wrong on our side.',
        body: `${refund} If it happens again, open an issue.`,
        actions: ['try-again', 'open-issue'],
      }
  }
}

const STOPPED_WHILE: Record<BuildStep, string> = {
  queued: 'Stopped before it started',
  downloading: 'Stopped while downloading',
  reading: 'Stopped while reading files',
  parsing: 'Stopped while parsing',
  resolving: 'Stopped while resolving imports',
  mapping: 'Stopped while mapping the architecture',
  building: 'Stopped while building the city',
}

const RUNNING: Record<BuildStep, string> = {
  queued: 'Open sea, waiting for the builder',
  downloading: 'Charting the sea',
  reading: 'Islands surfacing: one per top-level folder',
  parsing: 'Islands surfacing: one per top-level folder',
  resolving: 'Bridges and first buildings',
  mapping: 'Terraces settle into layers',
  building: 'Last buildings going up',
}

/** The tone of the figure's dot. */
export type CaptionTone = 'running' | 'done' | 'failed' | 'waiting' | 'cancelled'

export interface FigureCaption {
  tone: CaptionTone
  text: string
}

/**
 * The figure's caption. `city` is the built city's figures, once it is read: the caption names
 * the repository with them.
 */
export function figureCaption(
  view: ProgressView,
  repo: string,
  reconnecting: boolean,
  city: { buildings: number; islands: number } | null,
): FigureCaption {
  if (view.outcome === 'failed') {
    return { tone: 'failed', text: STOPPED_WHILE[view.step] }
  }
  if (view.outcome === 'cancelled') {
    return { tone: 'cancelled', text: 'Cancelled before it started' }
  }
  if (reconnecting) {
    return { tone: 'waiting', text: 'Paused on screen, still building on our side' }
  }
  if (view.outcome === 'paused') {
    return { tone: 'waiting', text: 'Paused, waiting for GitHub' }
  }
  if (view.outcome === 'done') {
    const text = city
      ? `${repo} · ${exactCount(city.buildings)} ${city.buildings === 1 ? 'building' : 'buildings'} on ${exactCount(city.islands)} ${city.islands === 1 ? 'island' : 'islands'}`
      : RUNNING.building
    return { tone: 'done', text }
  }
  return { tone: 'running', text: RUNNING[view.step] }
}

/** The stage a figure veils: a failure or a lost connection freezes it. */
export function figureVeiled(view: ProgressView, reconnecting: boolean): boolean {
  return reconnecting || view.outcome === 'failed' || view.outcome === 'cancelled'
}

const TAB: Record<BuildStep, string> = {
  queued: 'Queued',
  downloading: 'Downloading',
  reading: 'Reading files',
  parsing: 'Parsing',
  resolving: 'Resolving imports',
  mapping: 'Mapping',
  building: 'Building',
}

/** The tab's title while the build runs, "Parsing… · owner/repo"; none once it is over. */
export function tabTitle(view: ProgressView, repo: string): string | null {
  return view.outcome === 'running' || view.outcome === 'paused'
    ? `${TAB[view.step]}… · ${repo}`
    : null
}
