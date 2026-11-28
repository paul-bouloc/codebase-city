import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { Session } from '../session/session'
import { ProfileCard, QuotaCard } from './AccountCards'

function session(change: Partial<Session> = {}): Session {
  return {
    login: 'lena-okafor',
    avatarUrl: 'https://avatars.githubusercontent.com/u/1',
    memberSince: new Date('2026-03-04T10:00:00Z'),
    blocked: false,
    quota: { left: 7, limit: 10, resetsAt: new Date('2026-11-29T00:00:00Z') },
    ...change,
  }
}

const UTC = 'UTC'

describe('ProfileCard', () => {
  it('says who and since when, with the GitHub profile', () => {
    const html = renderToStaticMarkup(<ProfileCard session={session()} timeZone={UTC} />)
    expect(html).toContain('lena-okafor')
    expect(html).toContain('Signed in with GitHub · member since March 4, 2026')
    expect(html).toContain('href="https://github.com/lena-okafor"')
    expect(html).toContain('GitHub profile')
  })
})

describe('QuotaCard', () => {
  it('shows what is left today and when it resets', () => {
    const html = renderToStaticMarkup(<QuotaCard session={session()} timeZone={UTC} />)
    expect(html).toContain('>7<')
    expect(html).toContain('of 10 analyses left · resets at 12:00 AM')
    expect(html).toContain('<meter')
    expect(html).not.toContain('You can still open every city.')
  })

  it('at zero, says cities still open and when building resumes', () => {
    const empty = session({ quota: { ...session().quota, left: 0 } })
    const html = renderToStaticMarkup(<QuotaCard session={empty} timeZone={UTC} />)
    expect(html).toContain('>0<')
    expect(html).toContain('You can still open every city. Building resumes at 12:00 AM.')
  })

  it('for a blocked account, says only that it can’t build, and how to reach us', () => {
    const html = renderToStaticMarkup(
      <QuotaCard session={session({ blocked: true })} timeZone={UTC} />,
    )
    expect(html).toContain('Your account can’t build cities.')
    expect(html).toContain('Contact us on GitHub')
    expect(html).toContain('href="https://github.com/paul-bouloc/codebase-city/issues"')
    // Same tab: no target.
    expect(html).not.toContain('target=')
    expect(html).not.toContain('analyses left')
  })
})
