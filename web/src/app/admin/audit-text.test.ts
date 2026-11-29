import { describe, expect, it } from 'vitest'
import {
  actionLabel,
  auditDate,
  byFromValue,
  byLabel,
  byOptions,
  byValue,
  changeLabel,
  emptyText,
  targetLabel,
} from './audit-text'

const NOTHING = { before: null, after: null, detail: null, note: null }

describe('audit text', () => {
  it('names an action, and shows an unknown one as it is', () => {
    expect(actionLabel('old_commit_removed')).toBe('Old commit removed')
    expect(actionLabel('user_blocked')).toBe('User blocked')
    expect(actionLabel('quota_changed')).toBe('Quota changed')
    expect(actionLabel('city_launched_to_space')).toBe('city_launched_to_space')
  })

  it('says who did it', () => {
    expect(byLabel({ by: null })).toBe('system')
    expect(byLabel({ by: 'deleted user' })).toBe('deleted user')
  })

  it('names the target, or the user it concerns', () => {
    expect(targetLabel({ target: 'acme/harbor · 0101010', user: 'lena' })).toBe(
      'acme/harbor · 0101010',
    )
    expect(targetLabel({ target: null, user: 'lena-okafor' })).toBe('lena-okafor')
  })

  it('writes the change as the mockup does', () => {
    expect(
      changeLabel({
        ...NOTHING,
        before: 'Active',
        after: 'Blocked',
        note: 'Scripted builds of 40 forks',
      }),
    ).toBe('Active → Blocked · “Scripted builds of 40 forks”')
    expect(
      changeLabel({
        ...NOTHING,
        before: 'Stored',
        after: 'deleted',
        detail: '4th commit, limit 3',
      }),
    ).toBe('Stored → deleted · 4th commit, limit 3')
    expect(changeLabel({ ...NOTHING, after: 'Queued' })).toBe('Queued')
    expect(changeLabel(NOTHING)).toBe('')
  })

  it('dates a line in the browser’s time zone', () => {
    const date = new Date('2026-10-29T16:15:00Z')
    expect(auditDate(date, 'UTC')).toBe('Oct 29, 4:15 PM')
    expect(auditDate(date, 'Asia/Tokyo')).toBe('Oct 30, 1:15 AM')
  })

  it('lists who acted, keeping the login filtered on', () => {
    expect(byOptions(['harbor-admin'], { kind: 'anyone' }).map((o) => o.label)).toEqual([
      'Anyone',
      'harbor-admin',
      'system',
    ])
    expect(byOptions([], { kind: 'login', login: 'gone' }).map((o) => o.value)).toEqual([
      'anyone',
      'login:gone',
      'system',
    ])
    for (const by of [
      { kind: 'anyone' },
      { kind: 'system' },
      { kind: 'login', login: 'system' },
    ] as const) {
      expect(byFromValue(byValue(by))).toEqual(by)
    }
  })

  it('says why nothing shows, and offers a longer period', () => {
    expect(emptyText('denoland', 7)).toEqual({
      title: 'Nothing logged for “denoland” in the last 7 days.',
      text: 'The audit log keeps every admin action and system change for a year. Try a longer period.',
    })
    expect(emptyText('  ', 365)).toEqual({
      title: 'Nothing logged in the last 12 months.',
      text: 'The audit log keeps every admin action and system change for a year.',
    })
  })
})
