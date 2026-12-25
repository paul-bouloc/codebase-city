// The geometry of a one-series line chart drawn in SVG: scale, ticks, paths and the hovered point.

export interface ChartFrame {
  width: number
  height: number
  // Room around the plot for the axes' labels.
  left: number
  right: number
  top: number
  bottom: number
}

export interface ChartPoint {
  x: number
  y: number
}

// The top of the axis: a round number at or above every value, whose half is round too.
export function niceMax(values: readonly number[]): number {
  const highest = Math.max(0, ...values)
  if (highest <= 2) {
    return 2
  }
  const magnitude = 10 ** Math.floor(Math.log10(highest))
  for (const factor of [1, 2, 4, 6, 8, 10]) {
    if (factor * magnitude >= highest) {
      return factor * magnitude
    }
  }
  return 10 * magnitude
}

// Three ticks: 0, the middle and the top.
export function yTicks(max: number): number[] {
  return [0, max / 2, max]
}

export function xOf(index: number, count: number, frame: ChartFrame): number {
  const plot = frame.width - frame.left - frame.right
  return count <= 1 ? frame.left + plot / 2 : frame.left + (plot * index) / (count - 1)
}

export function yOf(value: number, max: number, frame: ChartFrame): number {
  const plot = frame.height - frame.top - frame.bottom
  const share = max > 0 ? Math.min(Math.max(value / max, 0), 1) : 0
  return frame.top + plot * (1 - share)
}

export function chartPoints(
  values: readonly number[],
  max: number,
  frame: ChartFrame,
): ChartPoint[] {
  return values.map((value, index) => ({
    x: xOf(index, values.length, frame),
    y: yOf(value, max, frame),
  }))
}

const round = (value: number) => Math.round(value * 100) / 100

export function linePath(points: readonly ChartPoint[]): string {
  return points
    .map((point, index) => `${index === 0 ? 'M' : 'L'}${round(point.x)} ${round(point.y)}`)
    .join(' ')
}

// The line closed down to the baseline, for the light fill under it.
export function areaPath(points: readonly ChartPoint[], frame: ChartFrame): string {
  const first = points[0]
  const last = points[points.length - 1]
  if (!first || !last) {
    return ''
  }
  const base = round(frame.height - frame.bottom)
  return `${linePath(points)} L${round(last.x)} ${base} L${round(first.x)} ${base} Z`
}

export interface ChartTick {
  index: number
  label: string
}

export type TickAnchor = 'start' | 'middle' | 'end'

// The labels at both ends stay within the plot.
export function tickAnchor(index: number, count: number): TickAnchor {
  return index === 0 ? 'start' : index === count - 1 ? 'end' : 'middle'
}

// The labels that fit side by side, the latest day first: a narrow chart drops the ones that would
// run into the next.
export function fittingTicks(
  ticks: readonly ChartTick[],
  count: number,
  frame: ChartFrame,
  characterWidth: number,
): ChartTick[] {
  const kept: ChartTick[] = []
  let limit = Number.POSITIVE_INFINITY
  for (const tick of [...ticks].sort((a, b) => b.index - a.index)) {
    const width = tick.label.length * characterWidth
    const shift = { start: 0, middle: width / 2, end: width }[tickAnchor(tick.index, count)]
    const start = xOf(tick.index, count, frame) - shift
    if (start + width <= limit) {
      kept.unshift(tick)
      limit = start - characterWidth
    }
  }
  return kept
}

// The point nearest to a horizontal position, in the chart's own units.
export function nearestIndex(x: number, count: number, frame: ChartFrame): number {
  if (count <= 1) {
    return 0
  }
  const step = (frame.width - frame.left - frame.right) / (count - 1)
  return Math.min(Math.max(Math.round((x - frame.left) / step), 0), count - 1)
}

// The tooltip sits right of the point, and turns to its left in the last third of the plot.
export function tooltipSide(x: number, frame: ChartFrame): 'left' | 'right' {
  const plot = frame.width - frame.left - frame.right
  return x > frame.left + (plot * 2) / 3 ? 'left' : 'right'
}
