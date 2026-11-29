import { describe, expect, it } from 'vitest'
import { barPlace, formatDuration } from './step-timeline'

describe('formatDuration', () => {
  it('writes seconds under a minute, then minutes and seconds', () => {
    expect(formatDuration(0)).toBe('0 s')
    expect(formatDuration(0.3)).toBe('<1 s')
    expect(formatDuration(-1)).toBe('0 s')
    expect(formatDuration(21)).toBe('21 s')
    expect(formatDuration(59.4)).toBe('59 s')
    expect(formatDuration(59.6)).toBe('1:00')
    expect(formatDuration(72)).toBe('1:12')
    expect(formatDuration(151)).toBe('2:31')
    expect(formatDuration(3725)).toBe('1:02:05')
  })
})

describe('barPlace', () => {
  it('places a step by its start and its duration on the whole run', () => {
    expect(barPlace(0, 21, 151)).toEqual({ left: 0, width: 21 / 151 })
    const last = barPlace(133, 18, 151)
    expect(last.left + last.width).toBeCloseTo(1)
  })

  it('keeps a bar inside the axis', () => {
    const late = barPlace(140, 30, 151)
    expect(late.left).toBe(140 / 151)
    expect(late.width).toBeCloseTo(11 / 151)
    expect(barPlace(-5, 10, 100)).toEqual({ left: 0, width: 0.05 })
    expect(barPlace(10, 5, 0)).toEqual({ left: 0, width: 0 })
  })
})
