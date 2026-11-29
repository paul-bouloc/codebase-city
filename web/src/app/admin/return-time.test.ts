import { describe, expect, it } from 'vitest'
import { clockTime, nextAt } from './return-time'

describe('the return time', () => {
  const now = new Date(2026, 10, 29, 14, 30)

  it('is today while the time is still to come', () => {
    expect(nextAt('15:00', now)).toBe(new Date(2026, 10, 29, 15, 0).toISOString())
  })

  it('is tomorrow once the time has passed', () => {
    expect(nextAt('09:15', now)).toBe(new Date(2026, 10, 30, 9, 15).toISOString())
    expect(nextAt('14:30', now)).toBe(new Date(2026, 10, 30, 14, 30).toISOString())
  })

  it('takes only a time of day', () => {
    expect(nextAt('', now)).toBeNull()
    expect(nextAt('24:00', now)).toBeNull()
    expect(nextAt('3 PM', now)).toBeNull()
  })

  it('reads back on the same clock', () => {
    expect(clockTime(new Date(2026, 10, 29, 15, 5).toISOString())).toBe('15:05')
  })
})
