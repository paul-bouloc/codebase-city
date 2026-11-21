import { MathUtils } from 'three'

// The tour's flight from one shot to the next: slow, starting and stopping softly, at a tilt
// that shows the buildings' sides, and rising between two places far apart to show the way.

/** A flight of the tour takes this long, in seconds. */
export const GLIDE_SECONDS = 2.5
/** The tour looks at the city this far from the vertical: closer to the horizon than a map. */
export const TOUR_POLAR = MathUtils.degToRad(62)
/** Between two places, the camera stands back at least this share of the way between them. */
const HOP = 0.8

/** Where the camera looks, on the ground, from how far, and at what tilt from the vertical. */
export interface Pose {
  x: number
  z: number
  distance: number
  polar: number
}

/** Slow to start, slow to stop: a cubic ease in and out, from 0 to 1. */
export function easeInOut(t: number): number {
  const at = Math.min(1, Math.max(0, t))
  return at < 0.5 ? 4 * at ** 3 : 1 - (-2 * at + 2) ** 3 / 2
}

/**
 * The pose `t` of the way through a flight, from 0 to 1. The distance changes by the same ratio
 * all along, as a zoom is felt, and rises in the middle when the way is longer than it shows.
 */
export function glidePose(from: Pose, to: Pose, t: number): Pose {
  const eased = easeInOut(t)
  const lerp = (a: number, b: number) => a + (b - a) * eased
  const along = Math.exp(lerp(Math.log(from.distance), Math.log(to.distance)))
  const middle = Math.sqrt(from.distance * to.distance)
  const way = Math.hypot(to.x - from.x, to.z - from.z)
  const rise = Math.max(0, way * HOP - middle) * Math.sin(Math.PI * eased)
  return {
    x: lerp(from.x, to.x),
    z: lerp(from.z, to.z),
    distance: along + rise,
    polar: lerp(from.polar, to.polar),
  }
}
