import { describe, expect, it } from 'vitest'
import { fragmentOf, hashOf, selectionOfHash } from './selection-hash'

const CAMERA = { x: 12.5, y: -40, distance: 80, azimuth: 30, polar: 55 }

describe('selection in the fragment', () => {
  it('writes a file or a folder, its slashes readable', () => {
    expect(hashOf({ kind: 'file', path: 'src/app.ts' })).toBe('#file=src/app.ts')
    expect(hashOf({ kind: 'dir', path: 'src/core' })).toBe('#dir=src/core')
    expect(hashOf(null)).toBe('')
  })

  it('reads back what it writes, odd characters included', () => {
    for (const path of ['src/a b#c?.ts', 'docs/100%.md', 'é/ü.ts', '/', 'a&cam=1,2,3,4,5.ts']) {
      expect(selectionOfHash(hashOf({ kind: 'file', path }))).toEqual({ kind: 'file', path })
      expect(fragmentOf(hashOf({ kind: 'file', path }, CAMERA))).toEqual({
        selection: { kind: 'file', path },
        camera: CAMERA,
      })
    }
  })

  it('keeps an unescaped & typed in a path', () => {
    expect(selectionOfHash('#file=docs/Q&A.md')).toEqual({ kind: 'file', path: 'docs/Q&A.md' })
    expect(fragmentOf('#dir=a&b&c&cam=1,2,3,4,5')).toEqual({
      selection: { kind: 'dir', path: 'a&b&c' },
      camera: { x: 1, y: 2, distance: 3, azimuth: 4, polar: 5 },
    })
    // After the camera, a stray piece is dropped: a camera never holds `&`.
    expect(fragmentOf('#cam=1,2,3,4,5&x&file=a.ts')).toEqual({
      selection: { kind: 'file', path: 'a.ts' },
      camera: { x: 1, y: 2, distance: 3, azimuth: 4, polar: 5 },
    })
    expect(selectionOfHash('#top&file=a.ts')).toEqual({ kind: 'file', path: 'a.ts' })
  })

  it('names nothing for any other fragment', () => {
    expect(selectionOfHash('')).toBeNull()
    expect(selectionOfHash('#top')).toBeNull()
    expect(selectionOfHash('#file=')).toBeNull()
    expect(selectionOfHash('#file=%E0')).toBeNull()
    expect(selectionOfHash('file=src/a.ts')).toBeNull()
  })
})

describe('camera in the fragment', () => {
  it('follows the selection, or stands alone', () => {
    expect(hashOf({ kind: 'dir', path: 'src' }, CAMERA)).toBe('#dir=src&cam=12.5,-40,80,30,55')
    expect(hashOf(null, CAMERA)).toBe('#cam=12.5,-40,80,30,55')
    expect(fragmentOf('#cam=12.5,-40,80,30,55')).toEqual({ selection: null, camera: CAMERA })
    expect(fragmentOf('#cam=12.5,-40,80,30,55&file=a.ts')).toEqual({
      selection: { kind: 'file', path: 'a.ts' },
      camera: CAMERA,
    })
  })

  it('keeps a tenth of a u and whole degrees, the heading within a turn', () => {
    const camera = { x: 1.234, y: -0.04, distance: 99.96, azimuth: -90.4, polar: 54.6 }
    expect(hashOf(null, camera)).toBe('#cam=1.2,0,100,270,55')
    expect(hashOf(null, { ...camera, azimuth: 725 })).toBe('#cam=1.2,0,100,5,55')
  })

  it('drops a camera it cannot read, and keeps the selection', () => {
    for (const cam of [
      '1,2,3,4',
      '1,2,3,4,5,6',
      '1,2,,4,5',
      '1,2,x,4,5',
      '1,2,0,4,5',
      '1,2,-3,4,5',
      '1,2,3,4,91',
      '1,2,3,4,-1',
      '1,2,Infinity,4,5',
    ]) {
      expect(fragmentOf(`#file=a.ts&cam=${cam}`), cam).toEqual({
        selection: { kind: 'file', path: 'a.ts' },
        camera: null,
      })
    }
  })
})
