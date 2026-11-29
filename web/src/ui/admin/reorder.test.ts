import { describe, expect, it } from 'vitest'
import { dragShift, dragTarget, keyMove, moveItem } from './reorder'

const REPOS = ['vercel/next.js', 'fastapi/fastapi', 'microsoft/vscode']

describe('moveItem', () => {
  it('moves one item and keeps the others in order', () => {
    expect(moveItem(REPOS, 1, 0)).toEqual(['fastapi/fastapi', 'vercel/next.js', 'microsoft/vscode'])
    expect(moveItem(REPOS, 0, 2)).toEqual(['fastapi/fastapi', 'microsoft/vscode', 'vercel/next.js'])
  })

  it('leaves the list as it is when nothing moves, without touching it', () => {
    const copy = moveItem(REPOS, 1, 1)
    expect(copy).toEqual(REPOS)
    expect(copy).not.toBe(REPOS)
    expect(moveItem(REPOS, 5, 0)).toEqual(REPOS)
  })
})

describe('keyMove', () => {
  it('moves the focused item one place with the arrows', () => {
    expect(keyMove('ArrowUp', 1, 3)).toEqual({ kind: 'move', to: 0 })
    expect(keyMove('ArrowDown', 1, 3)).toEqual({ kind: 'move', to: 2 })
  })

  it('goes to either end with Home and End', () => {
    expect(keyMove('Home', 2, 3)).toEqual({ kind: 'move', to: 0 })
    expect(keyMove('End', 0, 3)).toEqual({ kind: 'move', to: 2 })
  })

  it('stays put at the ends, still answering for the key', () => {
    expect(keyMove('ArrowUp', 0, 3)).toEqual({ kind: 'stay' })
    expect(keyMove('ArrowDown', 2, 3)).toEqual({ kind: 'stay' })
    expect(keyMove('Home', 0, 3)).toEqual({ kind: 'stay' })
    expect(keyMove('End', 2, 3)).toEqual({ kind: 'stay' })
  })

  it('leaves other keys alone', () => {
    expect(keyMove('ArrowLeft', 1, 3)).toEqual({ kind: 'ignore' })
    expect(keyMove('Enter', 1, 3)).toEqual({ kind: 'ignore' })
  })

  it('moves an item step by step to where the keys say', () => {
    let order = REPOS
    let index = 2
    for (const key of ['ArrowUp', 'ArrowUp', 'ArrowUp']) {
      const result = keyMove(key, index, order.length)
      if (result.kind === 'move') {
        order = moveItem(order, index, result.to)
        index = result.to
      }
    }
    expect(order).toEqual(['microsoft/vscode', 'vercel/next.js', 'fastapi/fastapi'])
  })
})

describe('dragTarget', () => {
  it('lands one place further each pitch moved, past half of it', () => {
    expect(dragTarget(0, 20, 52, 3)).toBe(0)
    expect(dragTarget(0, 27, 52, 3)).toBe(1)
    expect(dragTarget(2, -60, 52, 3)).toBe(1)
  })

  it('stays within the list', () => {
    expect(dragTarget(0, 1000, 52, 3)).toBe(2)
    expect(dragTarget(1, -1000, 52, 3)).toBe(0)
    expect(dragTarget(1, 30, 0, 3)).toBe(1)
  })
})

describe('dragShift', () => {
  it('slides the items passed over by one pitch the other way', () => {
    // Dragging the first item to the last place: the two others go up.
    expect([0, 1, 2].map((index) => dragShift(index, 0, 2, 52))).toEqual([0, -52, -52])
    // Dragging the last to the second place: only the second goes down.
    expect([0, 1, 2].map((index) => dragShift(index, 2, 1, 52))).toEqual([0, 52, 0])
    expect([0, 1, 2].map((index) => dragShift(index, 1, 1, 52))).toEqual([0, 0, 0])
  })
})
