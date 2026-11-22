import { describe, expect, it } from 'vitest'
import { panelKey, rowKey } from './dependents-keys'

describe('rowKey', () => {
  it('moves the active row, kept within the list', () => {
    expect(rowKey('ArrowDown', false, 3, 10, 9)).toEqual({ kind: 'move', to: 4 })
    expect(rowKey('Home', false, 5, 10, 9)).toEqual({ kind: 'move', to: 0 })
    expect(rowKey('End', false, 5, 10, 9)).toEqual({ kind: 'move', to: 9 })
  })

  it('does nothing past either end: the way on show stays', () => {
    expect(rowKey('ArrowDown', false, 9, 10, 9)).toEqual({ kind: 'none' })
    expect(rowKey('ArrowUp', false, 0, 10, 9)).toEqual({ kind: 'none' })
    expect(rowKey('Home', false, 0, 10, 9)).toEqual({ kind: 'none' })
    expect(rowKey('PageDown', false, 9, 10, 9)).toEqual({ kind: 'none' })
  })

  it('pages by the rows in view, one kept from the last page', () => {
    expect(rowKey('PageDown', false, 0, 6213, 9)).toEqual({ kind: 'move', to: 8 })
    expect(rowKey('PageUp', false, 20, 6213, 9)).toEqual({ kind: 'move', to: 12 })
  })

  it('starts from the first row when none is active', () => {
    expect(rowKey('ArrowDown', false, -1, 10, 9)).toEqual({ kind: 'move', to: 0 })
    expect(rowKey('Enter', false, -1, 10, 9)).toEqual({ kind: 'none' })
  })

  it('shows the way with Enter, opens the file with Shift+Enter, goes back with ←', () => {
    expect(rowKey('Enter', false, 2, 10, 9)).toEqual({ kind: 'chain' })
    expect(rowKey('Enter', true, 2, 10, 9)).toEqual({ kind: 'open' })
    expect(rowKey('ArrowLeft', false, 2, 10, 9)).toEqual({ kind: 'back' })
  })

  it('takes Space, which would start the tour, and leaves the other keys', () => {
    expect(rowKey(' ', false, 2, 10, 9)).toEqual({ kind: 'none' })
    expect(rowKey('Escape', false, 2, 10, 9)).toBeNull()
    expect(rowKey('s', false, 2, 10, 9)).toBeNull()
  })

  it('moves nothing in an empty list', () => {
    expect(rowKey('ArrowDown', false, -1, 0, 9)).toEqual({ kind: 'none' })
  })
})

describe('panelKey', () => {
  it('goes back with Esc, the filter typed in cleared first', () => {
    expect(
      panelKey('Escape', { modified: false, repeat: false, inFilter: false, filterTyped: false }),
    ).toBe('back')
    expect(
      panelKey('Escape', { modified: false, repeat: false, inFilter: false, filterTyped: true }),
    ).toBe('back')
    expect(
      panelKey('Escape', { modified: false, repeat: false, inFilter: true, filterTyped: true }),
    ).toBe('clear')
    expect(
      panelKey('Escape', { modified: false, repeat: false, inFilter: true, filterTyped: false }),
    ).toBe('back')
  })

  it('goes to the filter with /, and sorts with S, unless one is typing in it', () => {
    expect(
      panelKey('/', { modified: false, repeat: false, inFilter: false, filterTyped: false }),
    ).toBe('filter')
    expect(
      panelKey('s', { modified: false, repeat: false, inFilter: false, filterTyped: false }),
    ).toBe('sort')
    expect(
      panelKey('S', { modified: false, repeat: false, inFilter: false, filterTyped: false }),
    ).toBe('sort')
    expect(
      panelKey('/', { modified: false, repeat: false, inFilter: true, filterTyped: false }),
    ).toBeNull()
    expect(
      panelKey('s', { modified: false, repeat: false, inFilter: true, filterTyped: false }),
    ).toBeNull()
  })

  it('sorts once for S held down, the key still taken from the camera', () => {
    const held = { modified: false, repeat: true, inFilter: false, filterTyped: false }
    expect(panelKey('s', held)).toBe('none')
  })

  it('leaves a key with ⌘, Ctrl or Alt to the screen: ⌘K is the search', () => {
    expect(
      panelKey('/', { modified: true, repeat: false, inFilter: false, filterTyped: false }),
    ).toBeNull()
    expect(
      panelKey('Escape', { modified: true, repeat: false, inFilter: false, filterTyped: false }),
    ).toBeNull()
  })
})
