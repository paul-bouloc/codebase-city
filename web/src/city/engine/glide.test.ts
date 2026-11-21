import { describe, expect, it } from 'vitest'
import { easeInOut, glidePose, type Pose } from './glide'

const at = (x: number, z: number, distance: number, polar = 1): Pose => ({ x, z, distance, polar })

describe('easeInOut', () => {
  it('goes from 0 to 1 through the middle', () => {
    expect(easeInOut(0)).toBe(0)
    expect(easeInOut(0.5)).toBe(0.5)
    expect(easeInOut(1)).toBe(1)
  })

  it('starts and stops slowly', () => {
    expect(easeInOut(0.1)).toBeLessThan(0.01)
    expect(easeInOut(0.9)).toBeGreaterThan(0.99)
  })

  it('stays put before and after', () => {
    expect(easeInOut(-1)).toBe(0)
    expect(easeInOut(2)).toBe(1)
  })
})

describe('glidePose', () => {
  it('starts where the camera is and ends where it goes', () => {
    const from = at(0, 0, 50, 0.9)
    const to = at(100, 40, 80, 1.08)
    const close = (pose: Pose, expected: Pose) => {
      expect(pose.x).toBeCloseTo(expected.x)
      expect(pose.z).toBeCloseTo(expected.z)
      expect(pose.distance).toBeCloseTo(expected.distance)
      expect(pose.polar).toBeCloseTo(expected.polar)
    }
    close(glidePose(from, to, 0), from)
    close(glidePose(from, to, 1), to)
  })

  it('zooms by the same ratio all along, without rising, between two places in view', () => {
    const middle = glidePose(at(0, 0, 20), at(10, 0, 80), 0.5)
    expect(middle.distance).toBeCloseTo(40)
  })

  it('stands back in the middle of a long way, to show both ends', () => {
    const middle = glidePose(at(0, 0, 20), at(200, 0, 20), 0.5)
    // 0.8 of the 200 u between them.
    expect(middle.distance).toBeCloseTo(160)
  })
})
