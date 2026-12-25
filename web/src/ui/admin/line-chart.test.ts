import { describe, expect, it } from 'vitest'
import {
  areaPath,
  type ChartFrame,
  chartPoints,
  fittingTicks,
  linePath,
  nearestIndex,
  niceMax,
  tooltipSide,
  yTicks,
} from './line-chart'

const FRAME: ChartFrame = { width: 120, height: 70, left: 20, right: 0, top: 10, bottom: 10 }

describe('niceMax', () => {
  it('rounds the top up to a number whose half is round', () => {
    expect(niceMax([143, 200])).toBe(200)
    expect(niceMax([143])).toBe(200)
    expect(niceMax([41])).toBe(60)
    expect(niceMax([21, 3])).toBe(40)
    expect(niceMax([6])).toBe(6)
    expect(niceMax([1_284])).toBe(2_000)
    expect(niceMax([1_000])).toBe(1_000)
    expect(niceMax([100])).toBe(100)
    expect(niceMax([999])).toBe(1_000)
    expect(niceMax([10])).toBe(10)
  })

  it('keeps an axis for a flat or empty series', () => {
    expect(niceMax([])).toBe(2)
    expect(niceMax([0, 0])).toBe(2)
    expect(niceMax([1])).toBe(2)
  })

  it('gives whole ticks', () => {
    expect(yTicks(200)).toEqual([0, 100, 200])
    expect(yTicks(6)).toEqual([0, 3, 6])
  })
})

describe('chartPoints', () => {
  it('spreads the values across the plot, the top of the axis at its top', () => {
    expect(chartPoints([0, 50, 100], 100, FRAME)).toEqual([
      { x: 20, y: 60 },
      { x: 70, y: 35 },
      { x: 120, y: 10 },
    ])
  })

  it('centres a single value', () => {
    expect(chartPoints([5], 10, FRAME)).toEqual([{ x: 70, y: 35 }])
  })

  it('draws the line, and the area closed on the baseline', () => {
    const points = chartPoints([0, 100], 100, FRAME)
    expect(linePath(points)).toBe('M20 60 L120 10')
    expect(areaPath(points, FRAME)).toBe('M20 60 L120 10 L120 60 L20 60 Z')
    expect(areaPath([], FRAME)).toBe('')
  })
})

describe('fittingTicks', () => {
  const ticks = [
    { index: 0, label: 'Oct 1' },
    { index: 2, label: 'Oct 3' },
    { index: 10, label: 'Today' },
  ]

  it('keeps every label that has room', () => {
    expect(fittingTicks(ticks, 11, { ...FRAME, width: 420 }, 7)).toEqual(ticks)
  })

  it('drops the labels that would run into the next, never the last day', () => {
    const labels = (width: number) =>
      fittingTicks(ticks, 11, { ...FRAME, width }, 7).map((tick) => tick.label)
    expect(labels(180)).toEqual(['Oct 3', 'Today'])
    expect(labels(60)).toEqual(['Today'])
  })
})

describe('hover', () => {
  it('finds the nearest point, and stays on the series', () => {
    expect(nearestIndex(20, 3, FRAME)).toBe(0)
    expect(nearestIndex(44, 3, FRAME)).toBe(0)
    expect(nearestIndex(46, 3, FRAME)).toBe(1)
    expect(nearestIndex(500, 3, FRAME)).toBe(2)
    expect(nearestIndex(-5, 3, FRAME)).toBe(0)
    expect(nearestIndex(90, 1, FRAME)).toBe(0)
  })

  it('turns the tooltip to the left near the right edge', () => {
    expect(tooltipSide(70, FRAME)).toBe('right')
    expect(tooltipSide(100, FRAME)).toBe('left')
  })
})
