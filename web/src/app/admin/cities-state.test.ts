import { describe, expect, it } from 'vitest'
import { featuredRank, moveOrder, pageToShow, starOrder } from './cities-state'

describe('cities-state', () => {
  it('stars a city last, or takes it out', () => {
    expect(starOrder(['a/a', 'b/b'], 'c/c')).toEqual({
      next: ['a/a', 'b/b', 'c/c'],
      featured: true,
      rank: 3,
    })
    expect(starOrder(['a/a', 'b/b', 'c/c'], 'b/b')).toEqual({
      next: ['a/a', 'c/c'],
      featured: false,
      rank: 2,
    })
    // Pressed twice from the same order: the same change, never the city twice.
    const once = starOrder(['a/a'], 'b/b').next
    expect(starOrder(once, 'b/b').next).toEqual(['a/a'])
  })

  it('moves a city to its new place', () => {
    expect(moveOrder(['a/a', 'b/b', 'c/c'], 'c/c', 0)).toEqual(['c/c', 'a/a', 'b/b'])
    expect(moveOrder(['a/a', 'b/b', 'c/c'], 'a/a', 1)).toEqual(['b/b', 'a/a', 'c/c'])
    expect(moveOrder(['a/a', 'b/b'], 'a/a', 9)).toEqual(['b/b', 'a/a'])
    // Two moves in a row, each from the order the last one left.
    const first = moveOrder(['a/a', 'b/b', 'c/c'], 'c/c', 1)
    expect(moveOrder(first, 'c/c', 0)).toEqual(['c/c', 'a/a', 'b/b'])
    expect(moveOrder(['a/a'], 'z/z', 0)).toEqual(['a/a'])
  })

  it('reads a rank from the order', () => {
    expect(featuredRank(['a/a', 'b/b'], 'b/b')).toBe(2)
    expect(featuredRank(['a/a'], 'b/b')).toBeNull()
    expect(featuredRank(undefined, 'b/b')).toBeNull()
  })

  it('goes back to the last page once the one shown is emptied', () => {
    const empty = { total: 25, pageSize: 25, cities: [] }
    expect(pageToShow(empty, 2)).toBe(1)
    expect(pageToShow({ total: 60, pageSize: 25, cities: [] }, 4)).toBe(3)
    expect(pageToShow({ ...empty, cities: [1] }, 2)).toBeNull()
    expect(pageToShow({ ...empty, total: 0 }, 2)).toBeNull()
    expect(pageToShow(empty, 1)).toBeNull()
    expect(pageToShow(undefined, 2)).toBeNull()
  })
})
