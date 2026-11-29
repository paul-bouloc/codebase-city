import { type PerspectiveCamera, Vector3 } from 'three'
import type { AreaLabelText } from '../interaction/city-items'
import type { CityTarget } from '../interaction/picking'
import type { CityLayout } from '../world/layout'
import type { Vec3 } from '../world/units'
import { type LabelLean, type Measure, type PlacedLabel, pillSize } from './label-pills'
import {
  ISLAND_LABEL_PIXELS,
  LABEL_GRACE_MS,
  LABEL_HYSTERESIS,
  LABEL_SETTLE_MS,
  type LabelArea,
  type LabelCandidate,
  labelAreas,
  PARCEL_LABEL_PIXELS,
  placeLabels,
} from './label-placement'

// The labels of islands and folders: which of them show this frame, and where. The screen writes
// them; `LabelPills` draws them.

/** An island's label shows its line of figures once its plateau spans this many CSS pixels. */
const CAPTION_PIXELS = 160

/** A threshold, lowered for a label already on show: it goes only once well under it. */
function threshold(pixels: number, onShow: boolean | undefined): number {
  return onShow ? pixels / LABEL_HYSTERESIS : pixels
}

/** A canvas's size in CSS pixels. */
export interface CanvasSize {
  width: number
  height: number
}

interface Shown {
  target: LabelArea['target']
  x: number
  y: number
  width: number
  height: number
}

export class AreaLabels {
  private areas: LabelArea[] = []
  private texts: ReadonlyMap<string, AreaLabelText> = new Map()
  private readonly widths = new Map<string, number>()
  private shown: Shown[] = []
  /** The labels on show, by path, and whether with their line of figures. */
  private onShow = new Map<string, boolean>()
  /** The labels waiting to come, by path, and since when they have had room. */
  private waiting = new Map<string, number>()
  /** The labels on show over a label before them, by path, and since when. */
  private crowded = new Map<string, number>()
  private readonly projected = new Vector3()
  /** While the guide labels units: the labels that may still show, the others keep quiet. */
  private quiet: ((target: LabelArea['target']) => boolean) | null = null
  /** The canvas's size this frame, in CSS pixels: read once, not once an area. */
  private width = 0
  private height = 0

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly camera: PerspectiveCamera,
    private readonly measure: Measure = canvasMeasure(),
  ) {}

  /** The city whose islands and folders get labels; none for no city. */
  setLayout(layout: CityLayout | null): void {
    this.areas = layout ? labelAreas(layout) : []
    this.forget()
  }

  /** Forgets every label on show, waiting or crowded. */
  private forget(): void {
    this.shown = []
    this.onShow = new Map()
    this.waiting = new Map()
    this.crowded = new Map()
  }

  /** What each folder's label says, by path: a folder without one gets no label. */
  setTexts(texts: ReadonlyMap<string, AreaLabelText>): void {
    this.texts = texts
  }

  /** Measures the texts again: the fonts they are written in have loaded since. */
  remeasure(): void {
    this.widths.clear()
  }

  /**
   * Keeps every label quiet but those `keep` says, which come at once (the island under the
   * pointer); or, for null, lets them all speak again.
   */
  setQuiet(keep: ((target: LabelArea['target']) => boolean) | null): void {
    this.quiet = keep
  }

  /** Whether labels wait to come or go: the city must draw again for them, even standing still. */
  get pending(): boolean {
    return this.waiting.size > 0 || this.crowded.size > 0
  }

  /**
   * The labels on show this frame, `now` in ms. A label comes once it has had room for
   * `LABEL_SETTLE_MS` in a row; the selected one at once.
   *
   * With `still`, the labels of a picture of that size in CSS pixels instead: every label with
   * room comes at once, none lingers, and what the canvas shows is left as it was.
   */
  place(selected: CityTarget | null, now: number, still?: CanvasSize): PlacedLabel[] {
    if (still) {
      const { width, height } = this
      try {
        return this.arrange(selected, now, still)
      } finally {
        this.width = width
        this.height = height
      }
    }
    return this.arrange(selected, now, null)
  }

  private arrange(
    selected: CityTarget | null,
    now: number,
    still: CanvasSize | null,
  ): PlacedLabel[] {
    const width = still?.width ?? this.canvas.clientWidth
    const height = still?.height ?? this.canvas.clientHeight
    this.width = width
    this.height = height
    if (width === 0 || height === 0) {
      if (!still) {
        this.forget()
      }
      return []
    }
    const candidates: (LabelCandidate & { area: LabelArea; label: PlacedLabel })[] = []
    for (const area of this.areas) {
      const text = this.texts.get(area.path)
      if (!text) {
        continue
      }
      if (this.quiet && !this.quiet(area.target)) {
        continue
      }
      const island = area.target.kind === 'island'
      const isSelected = sameTarget(area.target, selected)
      const wasShown = still ? undefined : this.onShow.get(area.path)
      const span = area.extent * this.pixelsPerUnit(area.centre)
      const least = island ? ISLAND_LABEL_PIXELS : PARCEL_LABEL_PIXELS
      if (span < threshold(least, wasShown !== undefined) && !isSelected) {
        continue
      }
      const anchor = this.onCanvas(area.anchor)
      if (!anchor || anchor.x < 0 || anchor.x > width || anchor.y < 0 || anchor.y > height) {
        continue
      }
      const lean = island ? leanAway(anchor, this.onCanvas(area.centre)) : 'centre'
      const caption = island && span >= threshold(CAPTION_PIXELS, wasShown) ? text.caption : null
      const size = pillSize(island, text.name, caption, (line, font) => this.widthOf(line, font))
      const { x, y } = boxCorner(anchor, size, lean)
      candidates.push({
        island,
        span,
        selected: isSelected,
        shown: wasShown !== undefined || isSelected,
        x,
        y,
        ...size,
        area,
        label: {
          path: area.path,
          island,
          name: text.name,
          caption,
          selected: isSelected,
          lean,
          anchor: area.anchor,
          x: anchor.x,
          y: anchor.y,
          box: { x, y, ...size },
        },
      })
    }
    // Labels with room to come start, or keep, waiting; labels on show that meet one before
    // them start, or keep, their grace. The others wait no more.
    const room = placeLabels(candidates)
    // A still picture has no labels on show nor waiting: those with room are its labels.
    if (still) {
      return candidates.filter((_, at) => room[at]).map(({ label }) => label)
    }
    const waiting = new Map<string, number>()
    const crowded = new Map<string, number>()
    candidates.forEach(({ label, shown }, at) => {
      if (room[at] && !shown) {
        waiting.set(label.path, this.waiting.get(label.path) ?? now)
      } else if (!room[at] && shown) {
        crowded.set(label.path, this.crowded.get(label.path) ?? now)
      }
    })
    const pathAt = (at: number) => candidates[at]?.label.path ?? ''
    const placed = placeLabels(candidates, {
      ready: (at) =>
        this.quiet !== null || now - (waiting.get(pathAt(at)) ?? now) >= LABEL_SETTLE_MS,
      tolerated: (at) => now - (crowded.get(pathAt(at)) ?? now) < LABEL_GRACE_MS,
    })
    const kept = candidates.filter((_, at) => placed[at])
    candidates.forEach(({ label }, at) => {
      if (placed[at]) {
        waiting.delete(label.path)
      } else {
        crowded.delete(label.path)
      }
    })
    this.waiting = waiting
    this.crowded = crowded
    this.onShow = new Map(kept.map(({ label }) => [label.path, label.caption !== null]))
    this.shown = kept.map(({ area, x, y, width, height }) => ({
      target: area.target,
      x,
      y,
      width,
      height,
    }))
    return kept.map(({ label }) => label)
  }

  /**
   * The island or folder whose label is at this point of the canvas, in CSS pixels: an island's
   * first, it is drawn over a folder's.
   */
  at(x: number, y: number): LabelArea['target'] | null {
    const under = this.shown.filter(
      (label) =>
        x >= label.x && x <= label.x + label.width && y >= label.y && y <= label.y + label.height,
    )
    const found = under.find((label) => label.target.kind === 'island') ?? under[0]
    return found?.target ?? null
  }

  private widthOf(text: string, font: string): number {
    const key = `${font}\n${text}`
    let width = this.widths.get(key)
    if (width === undefined) {
      width = Math.ceil(this.measure(text, font))
      this.widths.set(key, width)
    }
    return width
  }

  /** A unit's span on screen at this point, in CSS pixels; 0 behind the camera. */
  private pixelsPerUnit(point: Vec3): number {
    const { camera } = this
    const depth = -this.projected.set(...point).applyMatrix4(camera.matrixWorldInverse).z
    if (depth <= 0) {
      return 0
    }
    return (this.height * camera.projectionMatrix.elements[5]) / 2 / depth
  }

  private onCanvas(point: Vec3): { x: number; y: number } | null {
    const projected = this.projected.set(...point).project(this.camera)
    if (projected.z > 1) {
      return null
    }
    return {
      x: ((projected.x + 1) / 2) * this.width,
      y: ((1 - projected.y) / 2) * this.height,
    }
  }
}

/** Which way an island's label runs: away from the island's middle, as the screen shows it. */
function leanAway(
  anchor: { x: number; y: number },
  centre: { x: number; y: number } | null,
): LabelLean {
  if (!centre) {
    return 'end'
  }
  const across = anchor.x - centre.x
  const down = anchor.y - centre.y
  if (Math.abs(across) >= Math.abs(down)) {
    return across >= 0 ? 'start' : 'end'
  }
  return down >= 0 ? 'below' : 'above'
}

/** The top left corner of a label's box, from its anchor and the way it runs. */
function boxCorner(
  anchor: { x: number; y: number },
  size: { width: number; height: number },
  lean: LabelLean,
): { x: number; y: number } {
  const x =
    lean === 'start' ? anchor.x : lean === 'end' ? anchor.x - size.width : anchor.x - size.width / 2
  const y =
    lean === 'above'
      ? anchor.y - size.height
      : lean === 'below'
        ? anchor.y
        : anchor.y - size.height / 2
  return { x, y }
}

function sameTarget(area: LabelArea['target'], selected: CityTarget | null): boolean {
  if (!selected || selected.kind !== area.kind || selected.island !== area.island) {
    return false
  }
  return area.kind === 'island' || (selected.kind === 'parcel' && selected.parcel === area.parcel)
}

/**
 * Measures on a canvas of its own, in the fonts the page loaded; without a page (tests), as if
 * each character were 0.6 of the font's size.
 */
export function canvasMeasure(): Measure {
  const context =
    typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d')
  return (text, font) => {
    if (!context) {
      const size = Number(/(\d+)px/.exec(font)?.[1] ?? 12)
      return text.length * size * 0.6
    }
    context.font = font
    return context.measureText(text).width
  }
}
