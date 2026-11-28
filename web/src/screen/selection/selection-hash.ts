// The selection lives in the URL's fragment: `#file=src/app.ts` or `#dir=src/core`, so
// a link opens the same sheet and the browser's Back and Forward go from one selection to another.
// A shared link adds the camera: `#file=src/app.ts&cam=12.5,-40,80,30,55`. The address bar never
// keeps it: the screen reads it once, on arrival, then drops it.

export interface ScreenSelection {
  kind: 'file' | 'dir'
  path: string
}

/**
 * Where a shared view looks from: the point aimed at on the board and the distance to it, in u;
 * the heading and the tilt from the vertical, in degrees.
 */
export interface SharedCamera {
  x: number
  y: number
  distance: number
  azimuth: number
  polar: number
}

/** The entries of a fragment this screen reads. */
const KEYS = new Set(['file', 'dir', 'cam'])

export interface Fragment {
  selection: ScreenSelection | null
  camera: SharedCamera | null
}

/** The fragment of a selection, and of a camera if given; empty for neither. Slashes stay readable. */
export function hashOf(selection: ScreenSelection | null, camera?: SharedCamera | null): string {
  const parts: string[] = []
  if (selection) {
    parts.push(`${selection.kind}=${encodeURIComponent(selection.path).replaceAll('%2F', '/')}`)
  }
  if (camera) {
    parts.push(`cam=${cameraText(camera)}`)
  }
  return parts.length > 0 ? `#${parts.join('&')}` : ''
}

/** What a fragment names: a selection and a camera, each null when absent or unreadable. */
export function fragmentOf(hash: string): Fragment {
  const body = hash.startsWith('#') ? hash.slice(1) : ''
  // Our paths escape their `&` (`%26`), but one typed by hand may not: a piece that names no
  // entry of ours (`#file=docs/Q&A.md`) goes on with the path before it.
  const entries: [key: string, value: string][] = []
  for (const piece of body.split('&')) {
    const equals = piece.indexOf('=')
    const key = piece.slice(0, equals)
    const last = entries.at(-1)
    if (KEYS.has(key)) {
      entries.push([key, piece.slice(equals + 1)])
    } else if (last && last[0] !== 'cam') {
      last[1] += `&${piece}`
    }
  }
  let selection: ScreenSelection | null = null
  let camera: SharedCamera | null = null
  for (const [key, value] of entries) {
    if (value === '') {
      continue
    }
    if ((key === 'file' || key === 'dir') && selection === null) {
      selection = pathOf(key, value)
    } else if (key === 'cam' && camera === null) {
      camera = cameraOf(value)
    }
  }
  return { selection, camera }
}

/** The selection a fragment names; null for none or for anything else. */
export function selectionOfHash(hash: string): ScreenSelection | null {
  return fragmentOf(hash).selection
}

function pathOf(kind: ScreenSelection['kind'], value: string): ScreenSelection | null {
  try {
    return { kind, path: decodeURIComponent(value) }
  } catch {
    // A broken escape (`%E0`) names nothing.
    return null
  }
}

// A tenth of a u is far below a pixel at any distance the camera allows; a degree, near enough.
function cameraText({ x, y, distance, azimuth, polar }: SharedCamera): string {
  const tenth = (value: number) => String(Math.round(value * 10) / 10 || 0)
  const degrees = (value: number) => String(Math.round(value) || 0)
  return [tenth(x), tenth(y), tenth(distance), degrees(heading(azimuth)), degrees(polar)].join(',')
}

/** A heading between 0 and 360 degrees. */
function heading(azimuth: number): number {
  const turned = Math.round(azimuth) % 360
  return turned < 0 ? turned + 360 : turned
}

/**
 * The camera of a fragment, or null when it is not five numbers, its distance not above zero or
 * its tilt not between the zenith and the horizon. The engine keeps the rest within its bounds.
 */
function cameraOf(value: string): SharedCamera | null {
  const numbers = value.split(',').map((text) => (text.trim() === '' ? Number.NaN : Number(text)))
  if (numbers.length !== 5 || !numbers.every(Number.isFinite)) {
    return null
  }
  const [x = 0, y = 0, distance = 0, azimuth = 0, polar = 0] = numbers
  if (distance <= 0 || polar < 0 || polar > 90) {
    return null
  }
  return { x, y, distance, azimuth: heading(azimuth), polar }
}
