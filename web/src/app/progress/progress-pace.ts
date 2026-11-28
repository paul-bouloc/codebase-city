import { BUILD_STEPS } from '../../ui/feedback/analysis-steps'
import type { Live } from './photo'
import { figureStageOf, type ProgressView, placing } from './progress-view'

/** Each step stays on screen at least this long, even when the analysis went past it sooner. */
export const STEP_MIN_MS = 800

/**
 * Where the list stands, from 0 (Waiting in line under way) to 6 (Building the city under way);
 * an ending comes one place after its step, once that step was seen under way.
 */
export function placeOf(view: ProgressView): number {
  const index = BUILD_STEPS.indexOf(view.step)
  return view.outcome === 'done' || view.outcome === 'failed' ? index + 1 : index
}

/** The place on screen, and since when. */
export interface Pace {
  place: number
  // `performance.now()`: a clock that never goes back when the system's is set.
  since: number
}

/**
 * The next place on screen. The first one shows at once, as does a cancel, or a step back; going
 * forward, one place at a time, each kept `min` ms at least. Returns `pace` itself when nothing
 * changes.
 */
export function advance(
  pace: Pace | null,
  view: ProgressView,
  now: number,
  min: number = STEP_MIN_MS,
): Pace {
  const target = placeOf(view)
  if (pace === null || view.outcome === 'cancelled' || target < pace.place) {
    return pace?.place === target ? pace : { place: target, since: now }
  }
  if (target === pace.place || now - pace.since < min) {
    return pace
  }
  return { place: pace.place + 1, since: now }
}

/**
 * The view on screen at `place`: the analysis's own once caught up; before that, the step at
 * `place` under way, with the figures it ended with.
 */
export function pacedView(view: ProgressView, live: Live | null, place: number): ProgressView {
  if (place >= placeOf(view)) {
    return view
  }
  const step = BUILD_STEPS[place] ?? 'queued'
  const meta: ProgressView['meta'] = {}
  const detail: ProgressView['detail'] = {}
  for (const id of BUILD_STEPS.slice(0, place + 1)) {
    if (view.meta[id] !== undefined) {
      meta[id] = view.meta[id]
    }
    if (view.detail[id] !== undefined) {
      detail[id] = view.detail[id]
    }
  }
  if (step === 'building' && live) {
    const buildings = placing(live)
    if (buildings) {
      meta.building = buildings
    }
  }
  const toParse = live?.filesToParse
  return {
    step,
    outcome: 'running',
    meta,
    detail,
    // The parsing went by: its bar shows full.
    bar:
      step === 'parsing' && toParse
        ? { value: toParse, max: toParse, label: 'Files parsed' }
        : null,
    stage: figureStageOf(step),
    resumesAt: null,
  }
}
