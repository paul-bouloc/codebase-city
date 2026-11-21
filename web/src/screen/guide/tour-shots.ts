import type { TourStep } from '../../data/generated/TourStep'
import type { GuideView } from '../../guide/guide-view'
import type { ResultIndex } from '../result-index'
import { guideFrame } from './guide-paths'
import { SHOT_SECONDS } from './tour-clock'

// The shots of a step of the tour: what the camera frames, one after the other, while the step
// is on show. Each shot is the paths framed together; none at all is the whole city.

/**
 * The shots of a step: each entry point; the foundations, then their island; each layer's
 * islands from the lowest up, then the whole city. Any other step, or one with a single shot to
 * show, frames what it shows at once.
 */
export function tourShots(step: TourStep, view: GuideView, index: ResultIndex): string[][] {
  const files = (rows: readonly number[]) => rows.flatMap((file) => index.filePaths[file] ?? [])
  const folders = (rows: readonly number[]) => rows.flatMap((dir) => index.folderPaths[dir] ?? [])
  const shots = ((): string[][] => {
    switch (step.kind) {
      case 'entryPoints':
        return view.pinned.map((file) => files([file]))
      case 'foundations':
        return view.pinned.length > 0 && view.folders.length > 0
          ? [files(view.pinned), folders(view.folders)]
          : []
      case 'layers': {
        const layers = layerIslands(index)
        return layers.length > 1 ? [...layers.map(folders), []] : []
      }
      default:
        return []
    }
  })()
  return shots.length > 1 ? shots : [guideFrame(view, index)]
}

/** The folders of the islands of each layer, from the lowest up. */
function layerIslands({ result }: ResultIndex): number[][] {
  const { dir, layer } = result.islands
  const byLayer = new Map<number, number[]>()
  layer.forEach((at, island) => {
    const folder = dir[island]
    if (at !== null && at !== undefined && folder !== undefined) {
      byLayer.set(at, [...(byLayer.get(at) ?? []), folder])
    }
  })
  return [...byLayer.entries()].sort(([a], [b]) => a - b).map(([, folders]) => folders)
}

/**
 * The shots that fit a step of `seconds`, 8 s each. When there are more, the last one stays
 * alone and the others are framed with their neighbours, in order, as evenly as they go.
 */
export function fitShots(shots: readonly string[][], seconds: number): string[][] {
  const most = Math.max(1, Math.floor(seconds / SHOT_SECONDS))
  if (shots.length <= most) {
    return [...shots]
  }
  if (most === 1) {
    return [shots.flat()]
  }
  const last = shots[shots.length - 1] ?? []
  const rest = shots.slice(0, -1)
  const count = most - 1
  const groups = Array.from({ length: count }, (_, group) =>
    rest
      .slice(
        Math.floor((group * rest.length) / count),
        Math.floor(((group + 1) * rest.length) / count),
      )
      .flat(),
  )
  return [...groups, last]
}

/** The shot on show, of `count` sharing a `seconds`-long step evenly, with `left` ms to go. */
export function shotAt(count: number, seconds: number, left: number): number {
  const part = (seconds * 1000) / count
  // A timer due at a shot's start may read a hair before it.
  const shot = Math.floor((seconds * 1000 - left + 0.5) / part)
  return Math.min(count - 1, Math.max(0, shot))
}

/** The ms left on the step when the shot after `shot` begins; null after the last. */
export function nextShotLeft(count: number, seconds: number, shot: number): number | null {
  return shot + 1 < count ? shotStartLeft(count, seconds, shot + 1) : null
}

/** The ms left on the step as `shot` begins: where a step opened on that shot starts its clock. */
export function shotStartLeft(count: number, seconds: number, shot: number): number {
  return (seconds * 1000 * (count - shot)) / count
}
