import { describe, expect, it } from 'vitest'
import { memberSinceDate, signedOutMove } from './account-text'

describe('memberSinceDate', () => {
  it('writes the day in full, in the browser’s time zone', () => {
    const date = new Date('2026-03-04T10:00:00Z')
    expect(memberSinceDate(date, 'UTC')).toBe('March 4, 2026')
    expect(memberSinceDate(new Date('2026-03-04T23:30:00Z'), 'Europe/Paris')).toBe('March 5, 2026')
  })
})

describe('signedOutMove', () => {
  it('sends to GitHub, unless a sign-in just came back without one', () => {
    expect(signedOutMove(false, false)).toBe('sign-in')
    expect(signedOutMove(true, true)).toBe('wait')
    expect(signedOutMove(true, false)).toBe('home')
  })
})
