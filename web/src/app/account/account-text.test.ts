import { describe, expect, it } from 'vitest'
import { leavesForHome, memberSinceDate } from './account-text'

describe('memberSinceDate', () => {
  it('writes the day in full, in the browser’s time zone', () => {
    const date = new Date('2026-03-04T10:00:00Z')
    expect(memberSinceDate(date, 'UTC')).toBe('March 4, 2026')
    expect(memberSinceDate(new Date('2026-03-04T23:30:00Z'), 'Europe/Paris')).toBe('March 5, 2026')
  })
})

describe('leavesForHome', () => {
  it('goes home once signed out, unless the deletion runs or is done', () => {
    expect(leavesForHome(false, 'asking')).toBe(false)
    expect(leavesForHome(true, 'asking')).toBe(true)
    expect(leavesForHome(true, 'failed')).toBe(true)
    expect(leavesForHome(true, 'deleting')).toBe(false)
    expect(leavesForHome(true, 'done')).toBe(false)
  })
})
