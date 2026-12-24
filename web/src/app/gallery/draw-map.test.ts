import { describe, expect, it } from 'vitest'
import type { CityMap } from '../../data/generated/CityMap'
import { buildingsByPaint, drawMap, MAP_WIDTH, type MapContext } from './draw-map'
import { GROUND_COLOURS, MAP_COLOURS, PAINT_COLOURS } from './map-colours'

const MAP: CityMap = {
  islands: { x: [100], y: [80], width: [200], height: [100] },
  bridges: { x: [300], y: [120], width: [40], height: [6] },
  grounds: { x: [110, 120], y: [90, 95], width: [60, 8], height: [60, 8] },
  natures: ['normal', 'tests'],
  side: 4,
  // (120, 100), (124, 100), then (120, 101).
  buildings: [100 * MAP_WIDTH + 120, 4, MAP_WIDTH - 4],
  paints: ['g', 's', 'g'],
}

/** What is drawn, in order: the colour and the rectangle. */
function drawn(map: CityMap | null) {
  const calls: { kind: string; style: unknown; at: number[] }[] = []
  const context = {
    fillStyle: '',
    strokeStyle: '',
    globalAlpha: 1,
    lineWidth: 1,
    beginPath: () => {},
    fill: () => {},
    fillRect(...at: number[]) {
      calls.push({ kind: 'fill', style: this.fillStyle, at })
    },
    strokeRect(...at: number[]) {
      calls.push({ kind: 'stroke', style: this.strokeStyle, at })
    },
    roundRect(...at: number[]) {
      calls.push({ kind: 'round', style: this.fillStyle, at })
    },
  }
  drawMap(context as unknown as MapContext, map)
  return calls
}

describe('buildingsByPaint', () => {
  it('adds up the steps between buildings', () => {
    expect([...buildingsByPaint(MAP)]).toEqual([
      [
        'g',
        [
          [120, 100],
          [120, 101],
        ],
      ],
      ['s', [[124, 100]]],
    ])
  })
})

describe('drawMap', () => {
  it('goes from the sea up to the buildings', () => {
    const styles = drawn(MAP).map(({ style }) => style)
    const order = [
      MAP_COLOURS.sea,
      MAP_COLOURS.shoal,
      MAP_COLOURS.wood,
      MAP_COLOURS.cliff,
      MAP_COLOURS.sand,
      GROUND_COLOURS.normal,
      GROUND_COLOURS.tests,
      PAINT_COLOURS.g,
      PAINT_COLOURS.s,
    ].map((style) => styles.indexOf(style))
    expect(order).not.toContain(-1)
    expect(order).toEqual([...order].sort((a, b) => a - b))
  })

  it('edges only the grounds large enough', () => {
    const edges = drawn(MAP).filter(({ kind }) => kind === 'stroke')
    expect(edges.map(({ at }) => at)).toEqual([[110.5, 90.5, 59, 59]])
  })

  it('draws the sea alone without a map', () => {
    const styles = new Set(drawn(null).map(({ style }) => style))
    expect(styles).toEqual(new Set([MAP_COLOURS.sea, 'white']))
  })
})
