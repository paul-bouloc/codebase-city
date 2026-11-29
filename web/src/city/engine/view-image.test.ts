import { describe, expect, it } from 'vitest'
import { picturePixels, VIEW_IMAGE } from './view-image'

describe('VIEW_IMAGE', () => {
  it('is 2400 by 1500, drawn as a canvas of 1200 by 750 CSS pixels', () => {
    expect(VIEW_IMAGE.width / VIEW_IMAGE.ratio).toBe(1200)
    expect(VIEW_IMAGE.height / VIEW_IMAGE.ratio).toBe(750)
    expect(VIEW_IMAGE.width / VIEW_IMAGE.height).toBe(1.6)
  })
})

describe('picturePixels', () => {
  it('turns rows read bottom up into rows top down, every pixel opaque', () => {
    // Two pixels wide, three rows: the bottom row first, as WebGL reads them.
    const rows = new Uint8Array([
      // bottom
      1, 1, 1, 10, 2, 2, 2, 20,
      // middle
      3, 3, 3, 30, 4, 4, 4, 40,
      // top
      5, 5, 5, 50, 6, 6, 6, 60,
    ])
    expect([...picturePixels(rows, 2, 3)]).toEqual([
      5, 5, 5, 255, 6, 6, 6, 255, 3, 3, 3, 255, 4, 4, 4, 255, 1, 1, 1, 255, 2, 2, 2, 255,
    ])
  })

  it('turns an even number of rows over where they are, without copying them', () => {
    const rows = new Uint8Array([1, 1, 1, 1, 2, 2, 2, 2])
    const pixels = picturePixels(rows, 1, 2)
    expect([...pixels]).toEqual([2, 2, 2, 255, 1, 1, 1, 255])
    expect(pixels.buffer).toBe(rows.buffer)
  })

  it('refuses pixels that do not make up the picture', () => {
    expect(() => picturePixels(new Uint8Array(12), 2, 2)).toThrow()
  })
})
