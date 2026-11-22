import { describe, expect, it } from 'vitest'
import { rowWindow, scrollToRow } from './row-window'

describe('rowWindow', () => {
  it('draws the rows in view and a few more on each side', () => {
    // Nine rows of 46 px in a box of 414 px, scrolled to the top.
    expect(rowWindow(0, 414, 46, 6213, 4)).toEqual({ first: 0, last: 8, start: 0, end: 13 })
    // Scrolled down by 10 rows and a half: row 10 is cut, row 19 too.
    expect(rowWindow(483, 414, 46, 6213, 4)).toEqual({ first: 10, last: 18, start: 6, end: 24 })
  })

  it('stops at the last row', () => {
    expect(rowWindow(0, 414, 46, 4, 4)).toEqual({ first: 0, last: 3, start: 0, end: 4 })
    expect(rowWindow(46 * 6204, 414, 46, 6213, 4)).toEqual({
      first: 6204,
      last: 6212,
      start: 6200,
      end: 6213,
    })
  })

  it('keeps the drawn rows bounded, however long the list', () => {
    const { start, end } = rowWindow(46 * 5000, 414, 46, 10_000, 4)
    expect(end - start).toBeLessThanOrEqual(9 + 1 + 2 * 4)
  })

  it('shows a row in a box shorter than one, and none without rows', () => {
    expect(rowWindow(0, 20, 46, 10, 0)).toEqual({ first: 0, last: 0, start: 0, end: 1 })
    expect(rowWindow(0, 414, 46, 0, 4)).toEqual({ first: 0, last: -1, start: 0, end: 0 })
  })
})

describe('scrollToRow', () => {
  it('scrolls as little as can be for the row to be wholly in view', () => {
    expect(scrollToRow(3, 0, 414, 46)).toBe(0)
    expect(scrollToRow(9, 0, 414, 46)).toBe(46)
    expect(scrollToRow(2, 230, 414, 46)).toBe(92)
  })
})
