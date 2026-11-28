import { describe, expect, it } from 'vitest'
import type { Session } from '../session/session'
import { cityAccount } from './city-account'

const SESSION: Session = {
  login: 'lena-okafor',
  avatarUrl: null,
  memberSince: new Date('2026-03-04T10:00:00Z'),
  blocked: false,
  quota: { left: 7, limit: 10, resetsAt: new Date('2026-11-29T00:00:00Z') },
}

describe('cityAccount', () => {
  it('leads to the account page, as the site header does', () => {
    expect(cityAccount(SESSION, () => {}).accountHref).toBe('/account')
  })

  it('says who, and what is left today', () => {
    const account = cityAccount(SESSION, () => {}, 'UTC')
    expect(account.login).toBe('lena-okafor')
    expect(account.avatarSrc).toBeUndefined()
    expect(account.quota).toContain('7 of 10')
  })

  it('signs out the user it was made for', () => {
    const signedOut: string[] = []
    cityAccount(SESSION, (login) => signedOut.push(login)).onSignOut()
    expect(signedOut).toEqual(['lena-okafor'])
  })
})
