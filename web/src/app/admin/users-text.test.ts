import { describe, expect, it } from 'vitest'
import {
  actedToast,
  atLimit,
  blockedLine,
  blockedToastBody,
  costLabel,
  cpuLabel,
  durationLabel,
  lastSeenLabel,
  parseQuota,
  quotaChanged,
  quotaDraft,
  quotaLabel,
  signedUpDate,
  startedLabel,
  usageLabel,
  usersEmpty,
  usersSummary,
  wantedQuota,
} from './users-text'

const NOW = new Date('2026-11-29T16:00:00Z')
const ago = (ms: number) => new Date(NOW.getTime() - ms)
const HOUR = 3_600_000
const DAY = 24 * HOUR

describe('users-text', () => {
  it('says how long ago a user was seen', () => {
    expect(lastSeenLabel(ago(10_000), NOW)).toBe('now')
    expect(lastSeenLabel(ago(12 * 60_000), NOW)).toBe('12 min ago')
    expect(lastSeenLabel(ago(6 * HOUR), NOW)).toBe('6 h ago')
    expect(lastSeenLabel(ago(30 * HOUR), NOW)).toBe('yesterday')
    expect(lastSeenLabel(ago(3 * DAY), NOW)).toBe('3 days ago')
    expect(lastSeenLabel(ago(15 * DAY), NOW)).toBe('2 weeks ago')
    expect(lastSeenLabel(ago(150 * DAY), NOW)).toBe('5 months ago')
    expect(lastSeenLabel(ago(400 * DAY), NOW)).toBe('a year ago')
    // A clock a little ahead.
    expect(lastSeenLabel(new Date(NOW.getTime() + 5000), NOW)).toBe('now')
  })

  it('writes processor time', () => {
    expect(cpuLabel(42_400)).toBe('42 s')
    expect(cpuLabel(18 * 60_000 + 30_000)).toBe('18 min')
    expect(cpuLabel(68 * 60_000)).toBe('1 h 08 min')
  })

  it('names a quota and a full day', () => {
    expect(quotaLabel({ customQuota: null, limit: 10 })).toBe('default (10)')
    expect(quotaLabel({ customQuota: 25, limit: 25 })).toBe('custom (25)')
    expect(atLimit({ today: 10, limit: 10 })).toBe(true)
    expect(atLimit({ today: 9, limit: 10 })).toBe(false)
    expect(atLimit({ today: 0, limit: 0 })).toBe(false)
    expect(usageLabel({ today: 3, limit: 10 })).toBe('3 of 10')
  })

  it('sums up the table', () => {
    expect(usersSummary(1284, 'today')).toBe('1,284 users · sorted by analyses today')
    expect(usersSummary(1, 'login')).toBe('1 user · sorted by login')
    expect(usersEmpty('zzk', 'blocked').title).toBe('No user matches “zzk”.')
    expect(usersEmpty(' ', 'all').title).toBe('No users yet')
    expect(usersEmpty('', 'blocked').title).toBe('No blocked users')
    expect(usersEmpty('', 'active').title).toBe('No active users')
  })

  it('dates in the browser’s time zone', () => {
    expect(signedUpDate(new Date('2026-04-17T12:00:00Z'), 'UTC')).toBe('Apr 17, 2026')
    expect(startedLabel(new Date('2026-11-29T10:42:00Z'), NOW, 'UTC')).toBe('Today 10:42 AM')
    expect(startedLabel(new Date('2026-11-28T23:00:00Z'), NOW, 'UTC')).toBe('Yesterday 11:00 PM')
    expect(startedLabel(new Date('2026-10-28T10:42:00Z'), NOW, 'UTC')).toBe('Oct 28, 10:42 AM')
    // Past midnight in Paris, not yet in UTC.
    expect(startedLabel(new Date('2026-11-28T23:30:00Z'), NOW, 'Europe/Paris')).toBe(
      'Today 12:30 AM',
    )
  })

  it('writes the history', () => {
    expect(durationLabel(151_000)).toBe('2:31')
    expect(durationLabel(null)).toBe('—')
    expect(costLabel({ state: 'done', cost: 2 })).toBe('2')
    expect(costLabel({ state: 'failed', cost: 0 })).toBe('refunded')
    expect(costLabel({ state: 'cancelled', cost: 0 })).toBe('refunded')
  })

  it('tells what a block did', () => {
    expect(
      blockedLine(
        { at: new Date('2026-10-29T16:15:00Z'), by: 'theo-marchand', reason: 'x' },
        'UTC',
      ),
    ).toBe('Blocked Oct 29, 4:15 PM by theo-marchand.')
    expect(
      blockedLine({ at: new Date('2026-10-29T16:15:00Z'), by: null, reason: null }, 'UTC'),
    ).toBe('Blocked Oct 29, 4:15 PM.')
    expect(blockedToastBody(1)).toBe('1 queued analysis was cancelled and refunded.')
    expect(blockedToastBody(2)).toBe('2 queued analyses were cancelled and refunded.')
  })

  it('reads a quota typed', () => {
    expect(parseQuota(' 25 ')).toEqual({ quota: 25 })
    expect(parseQuota('0')).toEqual({ quota: 0 })
    expect(parseQuota('201')).toHaveProperty('error')
    expect(parseQuota('2.5')).toHaveProperty('error')
    expect(parseQuota('')).toHaveProperty('error')
  })
})

describe('the quota card', () => {
  it('starts from the quota in force', () => {
    expect(quotaDraft(null, 10)).toEqual({ mode: 'default', typed: '10' })
    expect(quotaDraft(25, 25)).toEqual({ mode: 'custom', typed: '25' })
  })

  it('saves the default, or a number within bounds', () => {
    expect(wantedQuota({ mode: 'default', typed: 'abc' })).toEqual({ quota: null })
    expect(wantedQuota({ mode: 'custom', typed: '40' })).toEqual({ quota: 40 })
    expect(wantedQuota({ mode: 'custom', typed: '400' })).toHaveProperty('error')
  })

  it('tells a change', () => {
    expect(quotaChanged({ mode: 'default', typed: '10' }, null)).toBe(false)
    expect(quotaChanged({ mode: 'custom', typed: '10' }, null)).toBe(true)
    expect(quotaChanged({ mode: 'custom', typed: '25' }, 25)).toBe(false)
    expect(quotaChanged({ mode: 'custom', typed: 'x' }, 25)).toBe(true)
  })
})

describe('actedToast', () => {
  const lena = { login: 'lena-okafor', customQuota: null as number | null, limit: 10 }
  const acted = (fields: object) => ({
    user: {
      ...lena,
      today: 0,
      githubId: 1,
      avatarUrl: null,
      signedUpAt: NOW,
      lastSeenAt: NOW,
      total: 0,
      cpuMs: 0,
      blocked: false,
    },
    defaultQuota: 10,
    block: null,
    changed: true,
    cancelled: 0,
    ...fields,
  })

  it('says what changed, then its effect', () => {
    expect(actedToast({ kind: 'block', reason: 'x' }, lena, acted({ cancelled: 1 }))).toEqual({
      title: 'lena-okafor is blocked',
      body: '1 queued analysis was cancelled and refunded.',
    })
    expect(actedToast({ kind: 'resetUsage' }, lena, acted({})).body).toBe(
      'lena-okafor is back to 0 of 10 today. Logged in the audit log.',
    )
    const custom = acted({})
    custom.user = { ...custom.user, customQuota: 25, limit: 25 }
    expect(actedToast({ kind: 'quota', quota: 25 }, lena, custom).body).toBe(
      'lena-okafor: default (10) → custom (25), from now. Logged in the audit log.',
    )
    expect(actedToast({ kind: 'unblock' }, lena, acted({ changed: false })).title).toBe(
      'Nothing changed',
    )
  })
})
