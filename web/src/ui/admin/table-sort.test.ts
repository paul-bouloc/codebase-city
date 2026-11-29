import { describe, expect, it } from 'vitest'
import { nextSort, pageOf, rangeLabel, sortRows } from './table-sort'

describe('nextSort', () => {
  it('starts a new column in its own first direction', () => {
    expect(nextSort(null, 'login')).toEqual({ column: 'login', direction: 'ascending' })
    expect(nextSort({ column: 'login', direction: 'ascending' }, 'analyses', 'descending')).toEqual(
      { column: 'analyses', direction: 'descending' },
    )
  })

  it('turns the sorted column around', () => {
    const once = nextSort(null, 'login')
    const twice = nextSort(once, 'login')
    expect(twice.direction).toBe('descending')
    expect(nextSort(twice, 'login').direction).toBe('ascending')
  })
})

describe('sortRows', () => {
  const users = [
    { login: 'zoe', analyses: 3 },
    { login: 'Ada', analyses: 12 },
    { login: 'bob', analyses: null },
    { login: 'ada', analyses: 3 },
    { login: 'user10', analyses: 2 },
    { login: 'user9', analyses: 2 },
  ]

  it('sorts text without case and numbers inside text by value', () => {
    const logins = sortRows(users, (user) => user.login, 'ascending').map((user) => user.login)
    expect(logins).toEqual(['Ada', 'ada', 'bob', 'user9', 'user10', 'zoe'])
  })

  it('sorts numbers as numbers and keeps ties in their order', () => {
    const logins = sortRows(users, (user) => user.analyses, 'descending').map((user) => user.login)
    expect(logins).toEqual(['Ada', 'zoe', 'ada', 'user10', 'user9', 'bob'])
  })

  it('puts missing values last in both directions', () => {
    const up = sortRows(users, (user) => user.analyses, 'ascending')
    const down = sortRows(users, (user) => user.analyses, 'descending')
    expect(up.at(-1)?.login).toBe('bob')
    expect(down.at(-1)?.login).toBe('bob')
  })

  it('puts NaN last, with the missing values, and keeps the rest in order', () => {
    const values = sortRows([3, Number.NaN, 1, Number.NaN, 2, 0], (value) => value, 'ascending')
    expect(values.slice(0, 4)).toEqual([0, 1, 2, 3])
    expect(values.slice(4).every(Number.isNaN)).toBe(true)
  })

  it('leaves the given rows alone', () => {
    const before = users.map((user) => user.login)
    sortRows(users, (user) => user.login, 'descending')
    expect(users.map((user) => user.login)).toEqual(before)
  })
})

describe('pageOf and rangeLabel', () => {
  it('names the rows of a page and the way to the next ones', () => {
    const first = pageOf(143, 0, 10)
    expect(first).toEqual({ index: 0, start: 0, end: 10, hasPrevious: false, hasNext: true })
    expect(rangeLabel(first, 143, 'today')).toBe('1–10 of 143 today')
  })

  it('ends on a short last page', () => {
    const last = pageOf(143, 14, 10)
    expect(last).toMatchObject({ start: 140, end: 143, hasPrevious: true, hasNext: false })
    expect(rangeLabel(last, 143)).toBe('141–143 of 143')
  })

  it('brings a page past the end back to the last one', () => {
    expect(pageOf(25, 9, 10)).toMatchObject({ index: 2, start: 20, end: 25 })
    expect(pageOf(25, -3, 10).index).toBe(0)
  })

  it('treats a page size under one as one, and a lost index as the first page', () => {
    expect(pageOf(10, 0, 0)).toMatchObject({ start: 0, end: 1, hasNext: true })
    expect(rangeLabel(pageOf(10, 0, -5), 10)).toBe('1–1 of 10')
    expect(pageOf(10, Number.NaN, 5)).toEqual({
      index: 0,
      start: 0,
      end: 5,
      hasPrevious: false,
      hasNext: true,
    })
  })

  it('says an empty table holds nothing, with no way to move', () => {
    const empty = pageOf(0, 0, 10)
    expect(empty).toEqual({ index: 0, start: 0, end: 0, hasPrevious: false, hasNext: false })
    expect(rangeLabel(empty, 0)).toBe('0 of 0')
  })

  it('writes large totals with separators', () => {
    expect(rangeLabel(pageOf(1284, 0, 25), 1284)).toBe('1–25 of 1,284')
  })
})
