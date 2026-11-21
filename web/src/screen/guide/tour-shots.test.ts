import { describe, expect, it } from 'vitest'
import { decodeResult } from '../../data/decode-result'
import sample from '../../data/generated/sample-result.json'
import type { TourStep } from '../../data/generated/TourStep'
import { guideView } from '../../guide/guide-view'
import { indexResult } from '../result-index'
import { guideFrame } from './guide-paths'
import { fitShots, nextShotLeft, shotAt, shotStartLeft, tourShots } from './tour-shots'

const index = indexResult(decodeResult(sample))
const steps = index.result.tour.steps
const stepOf = (kind: TourStep['kind']) => {
  const step = steps.find((each) => each.kind === kind)
  if (!step) {
    throw new Error(`no ${kind} step in the sample`)
  }
  return step
}
const shotsOf = (step: TourStep, seconds = 12) =>
  tourShots(step, guideView(index.result, step), index, seconds)

describe('tourShots', () => {
  it('goes from one entry point to the next, the first first', () => {
    const step: TourStep = { kind: 'entryPoints', entries: [0, 1] }
    const roles = { ...index.result.roles, entries: { ...index.result.roles.entries } }
    roles.entries.file = [2, 5]
    roles.entries.dir = [null, null]
    const result = { ...index.result, roles }
    const shots = tourShots(step, guideView(result, step), { ...index, result }, 12)
    expect(shots).toEqual([[index.filePaths[2]], [index.filePaths[5]]])
  })

  it('frames a single entry point at once', () => {
    const step = stepOf('entryPoints')
    expect(shotsOf(step)).toEqual([guideFrame(guideView(index.result, step), index)])
  })

  it('shows the foundations, then their island', () => {
    expect(shotsOf(stepOf('foundations'))).toEqual([
      ['src/core/utils.ts', 'src/core/types.ts', 'src/core/events.ts'],
      ['src/core'],
    ])
  })

  it('climbs the layers from the lowest island, then shows the whole city', () => {
    const { folderPaths } = index
    expect(shotsOf(stepOf('layers'))).toEqual([
      [folderPaths[2]],
      [folderPaths[3], folderPaths[4]],
      [folderPaths[1]],
      [],
    ])
  })

  it('frames layers together when the step is too short for one shot each', () => {
    const { folderPaths } = index
    // 9 s: three shots of 3 s, the whole city last.
    expect(shotsOf(stepOf('layers'), 9)).toEqual([
      [folderPaths[2]],
      [folderPaths[3], folderPaths[4], folderPaths[1]],
      [],
    ])
  })

  it('frames any other step at once', () => {
    const step = stepOf('conductors')
    expect(shotsOf(step)).toEqual([guideFrame(guideView(index.result, step), index)])
  })
})

describe('fitShots', () => {
  it('keeps shots that fit', () => {
    expect(fitShots([['a'], ['b']], 3)).toEqual([['a'], ['b']])
  })

  it('frames neighbours together, in order, as evenly as they go', () => {
    const seven = ['1', '2', '3', '4', '5', '6', '7'].map((each) => [each])
    expect(fitShots(seven, 3)).toEqual([
      ['1', '2'],
      ['3', '4'],
      ['5', '6', '7'],
    ])
  })
})

describe('the shot on show', () => {
  it('shares the step evenly between its shots', () => {
    // 12 s, 3 shots of 4 s.
    expect(shotAt(3, 12, 12_000)).toBe(0)
    expect(shotAt(3, 12, 8001)).toBe(0)
    expect(shotAt(3, 12, 8000)).toBe(1)
    expect(shotAt(3, 12, 1)).toBe(2)
    expect(shotAt(3, 12, 0)).toBe(2)
  })

  it('tells when the next shot begins, none after the last', () => {
    expect(nextShotLeft(3, 12, 0)).toBe(8000)
    expect(nextShotLeft(3, 12, 1)).toBe(4000)
    expect(nextShotLeft(3, 12, 2)).toBeNull()
  })

  it('starts a step opened on a shot at that shot', () => {
    expect(shotAt(3, 12, shotStartLeft(3, 12, 1))).toBe(1)
    expect(shotStartLeft(3, 12, 0)).toBe(12_000)
  })
})
