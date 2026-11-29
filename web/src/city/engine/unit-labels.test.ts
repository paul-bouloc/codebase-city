import { PerspectiveCamera } from 'three'
import { describe, expect, it } from 'vitest'
import type { CityGuideUnit } from '../interaction/city-guide'
import type { CityLayout } from '../world/layout'
import { UnitLabels } from './unit-labels'

const WIDTH = 1000
const HEIGHT = 600

/** Three islands in a row, the first with a folder. */
const LAYOUT: CityLayout = {
  islands: [-60, -10, 40].map((x, at) => ({
    path: `app-${at}`,
    layer: 1,
    plateau: { x, y: -10, width: 20, height: 20 },
    parcels:
      at === 0
        ? [
            {
              rect: { x: x + 2, y: -8, width: 10, height: 10 },
              path: 'app-0/ui',
              level: 1,
              nature: 'normal',
            },
          ]
        : [],
    lots: [],
  })),
  bounds: { x: -60, y: -10, width: 120, height: 20 },
}

/** Ten pixels a character, whatever the font. */
const measure = (text: string) => text.length * 10

function setup() {
  const canvas = { clientWidth: WIDTH, clientHeight: HEIGHT } as unknown as HTMLCanvasElement
  const camera = new PerspectiveCamera(50, WIDTH / HEIGHT, 0.1, 5000)
  camera.position.set(0, 150, 45)
  camera.lookAt(0, 0, 0)
  camera.updateMatrixWorld()
  camera.updateProjectionMatrix()
  const labels = new UnitLabels(canvas, camera, measure)
  labels.setLayout(LAYOUT)
  return { labels, camera }
}

const label = (name: string, caption: string | null = null) => ({ name, caption })

describe('UnitLabels', () => {
  it('pins each unit straight over its largest island, a group with a leader to each', () => {
    const { labels } = setup()
    const units: CityGuideUnit[] = [
      { islands: [1, 2], parcel: null, label: label('billing', '2 apps · 40 files') },
      { islands: [0], parcel: null, label: label('web') },
    ]
    labels.setUnits(units)
    const placed = labels.place()
    expect(placed.map((each) => [each.name, each.guide, each.leads?.length])).toEqual([
      ['billing', 'full', 2],
      ['web', 'short', 1],
    ])
    for (const each of placed) {
      // Straight over its anchor, the middle of its island
      expect(each.box.y + each.box.height).toBeLessThanOrEqual(each.y)
      expect(each.box.x + each.box.width / 2).toBeCloseTo(each.x)
    }
    expect(labels.active).toBe(true)
    // The unit under the pointer has its leaders lit up
    expect(labels.place([], 0).map((each) => each.lit)).toEqual([true, false])
  })

  it('centres the count of a link on its way, a click on it going to what lies under', () => {
    const { labels } = setup()
    labels.setUnits([{ islands: [1], parcel: null, label: label('web') }])
    const placed = labels.place([
      { key: 'link', anchor: [0, 0, 0], stack: 0, files: '612 files', typeOnly: null },
    ])
    const found = placed.find((each) => each.guide === 'count')
    expect(found?.name).toBe('612 files')
    expect(found?.leads).toEqual([])
    expect(found && found.box.x + found.box.width / 2).toBeCloseTo(found?.x ?? 0)
    expect(found && found.box.y + found.box.height / 2).toBeCloseTo(found?.y ?? 0)
    // Drawn in depth order with the units' labels
    expect(placed.map((each) => each.order)).toEqual([0, 1])
    expect(labels.at(found?.x ?? 0, found?.y ?? 0)).toBeNull()
    // A second count on the same way stands under the first
    const [first, second] = labels
      .place([
        { key: 'a', anchor: [0, 0, 0], stack: 0, files: '1 file', typeOnly: null },
        { key: 'b', anchor: [0, 0, 0], stack: 1, files: '2 files', typeOnly: null },
      ])
      .filter((each) => each.guide === 'count')
    expect(second?.box.y).toBeGreaterThan((first?.box.y ?? 0) + (first?.box.height ?? 0))
  })

  it('labels a package inside another by its parcel, and keeps its host island named', () => {
    const { labels } = setup()
    labels.setUnits([
      { islands: [], parcel: { island: 0, parcel: 0 }, label: label('ui', 'library inside web') },
    ])
    const [placed] = labels.place()
    expect(placed?.guide).toBe('parcel')
    expect(labels.hosts(0)).toBe(true)
    expect(labels.hosts(1)).toBe(false)
  })

  it('never moves a label aside, and orders labels from the farthest to the nearest', () => {
    const { labels, camera } = setup()
    labels.setUnits([
      { islands: [1], parcel: null, label: label('api') },
      { islands: [0], parcel: null, label: label('web') },
    ])
    const placed = labels.place()
    for (const each of placed) {
      expect(each.box.x + each.box.width / 2).toBeCloseTo(each.x)
    }
    // Seen from the west, the island at x = -60 is the nearer: drawn last, over the other
    camera.position.set(-200, 100, 0)
    camera.lookAt(0, 0, 0)
    camera.updateMatrixWorld()
    expect(labels.place().map((each) => [each.name, each.order])).toEqual([
      ['api', 0],
      ['web', 1],
    ])
    camera.position.set(200, 100, 0)
    camera.lookAt(0, 0, 0)
    camera.updateMatrixWorld()
    expect(labels.place().map((each) => each.name)).toEqual(['web', 'api'])
  })

  it('finds the island under a label, and gives no label to a unit without one', () => {
    const { labels } = setup()
    labels.setUnits([
      { islands: [2], parcel: null, label: label('api') },
      { islands: [0], parcel: null, label: null },
    ])
    const [placed] = labels.place()
    expect(placed && labels.at(placed.box.x + 1, placed.box.y + 1)).toEqual({
      kind: 'island',
      island: 2,
    })
    expect(labels.at(0, 0)).toBeNull()
    labels.setUnits([])
    expect(labels.place()).toEqual([])
    expect(labels.active).toBe(false)
  })

  it('places a still picture’s labels at its own size, the canvas’s left as they were', () => {
    const { labels } = setup()
    labels.setUnits([{ islands: [2], parcel: null, label: label('api') }])
    const [onCanvas] = labels.place()
    const [inPicture] = labels.place([], null, { width: 2 * WIDTH, height: 2 * HEIGHT })
    expect(inPicture?.x).toBeCloseTo(2 * (onCanvas?.x ?? 0))
    expect(inPicture?.y).toBeCloseTo(2 * (onCanvas?.y ?? 0))
    // What a click finds is still the canvas's label.
    expect(onCanvas && labels.at(onCanvas.box.x + 1, onCanvas.box.y + 1)).toEqual({
      kind: 'island',
      island: 2,
    })
  })
})
