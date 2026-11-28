import { describe, expect, it } from 'vitest'
import { headerState, quotaLine, readSession, type Session } from './session'

const ME = {
  githubId: 1,
  login: 'lena-okafor',
  avatarUrl: 'https://avatars.githubusercontent.com/u/1',
  memberSince: '2026-03-04T10:00:00Z',
  blocked: false,
  quota: { left: 7, limit: 10, resetsAt: '2026-11-29T00:00:00Z' },
}

function session(left: number, blocked = false): Session {
  return { ...readSession(ME), blocked, quota: { ...readSession(ME).quota, left } }
}

describe('readSession', () => {
  it('reads the answer of /api/me', () => {
    expect(readSession(ME)).toEqual({
      login: 'lena-okafor',
      avatarUrl: 'https://avatars.githubusercontent.com/u/1',
      memberSince: new Date('2026-03-04T10:00:00Z'),
      blocked: false,
      quota: { left: 7, limit: 10, resetsAt: new Date('2026-11-29T00:00:00Z') },
    })
    expect(readSession({ ...ME, avatarUrl: null }).avatarUrl).toBeNull()
  })

  it('refuses anything else', () => {
    for (const body of [
      null,
      'lena',
      { ...ME, login: 3 },
      { ...ME, quota: null },
      { ...ME, quota: { ...ME.quota, resetsAt: 'tomorrow' } },
      { ...ME, blocked: 'no' },
      { ...ME, memberSince: undefined },
      { ...ME, memberSince: 'March' },
    ]) {
      expect(() => readSession(body)).toThrow()
    }
  })
})

describe('headerState', () => {
  it('follows the session and what is left today', () => {
    expect(headerState(null)).toBe('out')
    expect(headerState(session(7))).toBe('in')
    expect(headerState(session(3))).toBe('in')
    expect(headerState(session(2))).toBe('in-low')
    expect(headerState(session(1))).toBe('in-low')
    expect(headerState(session(0))).toBe('in-empty')
    expect(headerState(session(7, true))).toBe('in-blocked')
    expect(headerState(session(0, true))).toBe('in-blocked')
  })
})

describe('quotaLine', () => {
  it('gives the reset in the browser time zone', () => {
    expect(quotaLine(session(7), 'Europe/Paris')).toBe(
      '7 of 10 analyses left today · resets at 1:00 AM',
    )
    expect(quotaLine(session(0), 'UTC')).toBe('0 of 10 analyses left today · resets at 12:00 AM')
  })

  it('says nothing for a blocked account', () => {
    expect(quotaLine(session(7, true))).toBeUndefined()
  })
})
