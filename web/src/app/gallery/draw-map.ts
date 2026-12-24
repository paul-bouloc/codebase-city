import type { CityMap } from '../../data/generated/CityMap'
import type { Paint } from '../../data/generated/Paint'
import type { Rects } from '../../data/generated/Rects'
import { GROUND_COLOURS, MAP_COLOURS, PAINT_COLOURS } from './map-colours'

/** The frame the server gives maps in. */
export const MAP_WIDTH = 600
export const MAP_HEIGHT = 360

// In units, two to a pixel.
const GRID = 40
const SHOAL = 12
const CLIFF = 6
// A ground smaller than this on a side is drawn without its edge, which would cover it.
const EDGED = 16

/** What drawing a map takes of a canvas. */
export type MapContext = Pick<
  CanvasRenderingContext2D,
  | 'fillStyle'
  | 'strokeStyle'
  | 'globalAlpha'
  | 'lineWidth'
  | 'fillRect'
  | 'strokeRect'
  | 'beginPath'
  | 'roundRect'
  | 'fill'
>

function each(rects: Rects, draw: (x: number, y: number, w: number, h: number, i: number) => void) {
  for (let i = 0; i < rects.x.length; i++) {
    draw(rects.x[i] ?? 0, rects.y[i] ?? 0, rects.width[i] ?? 0, rects.height[i] ?? 0, i)
  }
}

/** The top left corner of each building, by paint. */
export function buildingsByPaint(map: CityMap): Map<Paint, [x: number, y: number][]> {
  const byPaint = new Map<Paint, [number, number][]>()
  let spot = 0
  map.buildings.forEach((step, index) => {
    spot += step
    const paint = map.paints[index] ?? 'c'
    const spots = byPaint.get(paint) ?? []
    byPaint.set(paint, spots)
    spots.push([spot % MAP_WIDTH, Math.floor(spot / MAP_WIDTH)])
  })
  return byPaint
}

/** The sea, then the city if there is one, from the shoals up to the buildings. */
export function drawMap(context: MapContext, map: CityMap | null) {
  context.fillStyle = MAP_COLOURS.sea
  context.fillRect(0, 0, MAP_WIDTH, MAP_HEIGHT)
  context.fillStyle = 'white'
  context.globalAlpha = 0.07
  for (let x = GRID; x < MAP_WIDTH; x += GRID) {
    context.fillRect(x, 0, 2, MAP_HEIGHT)
  }
  for (let y = GRID; y < MAP_HEIGHT; y += GRID) {
    context.fillRect(0, y, MAP_WIDTH, 2)
  }
  context.globalAlpha = 1
  if (!map) {
    return
  }

  context.fillStyle = MAP_COLOURS.shoal
  each(map.islands, (x, y, w, h) => {
    context.beginPath()
    context.roundRect(x - SHOAL, y - SHOAL, w + 2 * SHOAL, h + CLIFF + 2 * SHOAL, SHOAL)
    context.fill()
  })
  context.fillStyle = MAP_COLOURS.wood
  each(map.bridges, (x, y, w, h) => context.fillRect(x, y, w, h))
  context.fillStyle = MAP_COLOURS.cliff
  each(map.islands, (x, y, w, h) => context.fillRect(x, y + CLIFF, w, h))
  context.fillStyle = MAP_COLOURS.sand
  each(map.islands, (x, y, w, h) => context.fillRect(x, y, w, h))

  context.strokeStyle = MAP_COLOURS.edge
  context.lineWidth = 1
  each(map.grounds, (x, y, w, h, i) => {
    context.fillStyle = GROUND_COLOURS[map.natures[i] ?? 'normal']
    context.fillRect(x, y, w, h)
    if (w >= EDGED && h >= EDGED) {
      context.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1)
    }
  })
  for (const [paint, spots] of buildingsByPaint(map)) {
    context.fillStyle = PAINT_COLOURS[paint]
    for (const [x, y] of spots) {
      context.fillRect(x, y, map.side, map.side)
    }
  }
}
